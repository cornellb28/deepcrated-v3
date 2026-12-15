// ── Local library backups: wired to the real library ─────────────────────
// The daily schedule, Back up now, and what Settings shows. Free, offline and
// on for everyone by default; the DJ can switch daily copies off. Copies go
// to a folder beside the library (userData/cratecloud/backups).
//
// Imports db.ts, so it loads with index.ts (after the launch screen), never
// from boot.ts.

import { app, BrowserWindow, dialog, shell } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, statSync } from 'fs'
import { join } from 'path'
import {
  backupLibraryTo,
  getLibraryCounts,
  getLibraryLocation,
  getSetting,
  setSetting
} from '../db'
import {
  createBackup,
  deleteBackupFiles,
  isDailyDue,
  listBackups,
  pruneBackups,
  type BackupEntry,
  type BackupKind,
  type CreateBackupResult
} from './core'
import {
  checkLocation,
  mirrorBackups,
  readLocationState,
  restoreCovers,
  writeLocationState,
  type LocationState
} from './mirror'
import {
  cancelPendingRestore,
  checkForRestore,
  readRestoreResult,
  requestRestore,
  setPendingUndo,
  updateRestoreResult,
  type RestoreResult
} from './restore'

// Absent means on. Only an explicit 'off' turns daily copies off.
export const BACKUP_AUTO_SETTING_KEY = 'backup_auto'

const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000
const CHECK_EVERY_MS = 30 * 60 * 1000

export interface BackupOutcome {
  at: string
  kind: BackupKind
  // The new backup's id, when one was made.
  id?: string
  status: CreateBackupResult['status']
  error?: string
  freeBytes?: number
  neededBytes?: number
}

export interface BackupStatus {
  autoEnabled: boolean
  running: boolean
  folder: string
  backups: BackupEntry[]
  // The most recent attempt this session, so Settings can say why a backup
  // was skipped (low space, a failed check). Null until one has run.
  lastOutcome: BackupOutcome | null
  // The last restore's outcome, until the DJ closes the notice.
  lastRestore: RestoreResult | null
  // The second location, if one is chosen.
  location: LocationStatus
}

export interface LocationStatus {
  path: string | null
  sameDrive: boolean
  copying: boolean
  lastCopyAt: string | null
  lastError: string | null
  lastErrorAt: string | null
}

let inFlight: Promise<BackupOutcome> | null = null
let lastOutcome: BackupOutcome | null = null
// A daily copy found identical to the newest backup is discarded; this keeps
// the schedule from retrying it every half hour for the rest of the day.
let lastDailyCheckAt: Date | null = null
let timer: ReturnType<typeof setInterval> | null = null
let notify: () => void = () => {}

export function backupFolder(): string {
  return join(getLibraryLocation().dir, 'backups')
}

export function isAutoBackupEnabled(): boolean {
  return getSetting(BACKUP_AUTO_SETTING_KEY) !== 'off'
}

export function setAutoBackupEnabled(enabled: boolean): void {
  setSetting(BACKUP_AUTO_SETTING_KEY, enabled ? 'on' : 'off')
  notify()
}

function librarySizeBytes(): number {
  const { dbPath } = getLibraryLocation()
  let total = 0
  for (const p of [dbPath, `${dbPath}-wal`]) {
    if (existsSync(p)) total += statSync(p).size
  }
  return total
}

async function run(kind: BackupKind): Promise<BackupOutcome> {
  const dir = backupFolder()
  const result = await createBackup({
    dir,
    kind,
    appVersion: app.getVersion(),
    copyTo: backupLibraryTo,
    sourceBytes: librarySizeBytes(),
    skipIfUnchanged: kind === 'daily'
  })
  if (result.status === 'created' || result.status === 'unchanged') {
    try {
      pruneBackups(dir, new Date())
    } catch (err) {
      console.error('[backup] pruning old backups failed:', err)
    }
  }
  if (result.status === 'failed') console.error(`[backup] ${kind} backup failed:`, result.error)
  if (result.status === 'skipped-low-space') {
    console.warn(`[backup] ${kind} backup skipped: low disk space`, result)
  }
  return {
    at: new Date().toISOString(),
    kind,
    id: result.status === 'created' ? result.backup.id : undefined,
    status: result.status,
    error: result.status === 'failed' ? result.error : undefined,
    freeBytes: result.status === 'skipped-low-space' ? result.freeBytes : undefined,
    neededBytes: result.status === 'skipped-low-space' ? result.neededBytes : undefined
  }
}

// One backup at a time. A second request waits for the first to finish and
// then makes its own copy, so Back up now always produces a fresh one.
export async function backUp(kind: BackupKind): Promise<BackupOutcome> {
  while (inFlight) await inFlight.catch(() => {})
  const job = run(kind)
  inFlight = job
  notify()
  try {
    const outcome = await job
    lastOutcome = outcome
    if (kind === 'daily') lastDailyCheckAt = new Date()
    // The pre-restore copy is followed by a restart; copying it out would
    // only hold the quit up. It goes out with the next backup.
    if (outcome.status === 'created' && kind !== 'pre-restore') void copyToSecondLocation()
    return outcome
  } finally {
    inFlight = null
    notify()
  }
}

export function getBackupStatus(): BackupStatus {
  return {
    autoEnabled: isAutoBackupEnabled(),
    running: inFlight !== null,
    folder: backupFolder(),
    backups: listBackups(backupFolder()),
    lastOutcome,
    lastRestore: visibleRestoreResult(),
    location: locationStatus()
  }
}

function visibleRestoreResult(): RestoreResult | null {
  const result = readRestoreResult(getLibraryLocation().dir)
  return result && !result.dismissed ? result : null
}

function newestDailyAt(): Date | null {
  const newest = listBackups(backupFolder()).find((b) => b.kind === 'daily')
  const onDisk = newest ? new Date(newest.createdAt) : null
  if (!onDisk) return lastDailyCheckAt
  if (!lastDailyCheckAt) return onDisk
  return onDisk > lastDailyCheckAt ? onDisk : lastDailyCheckAt
}

async function dailyTick(): Promise<void> {
  // Catches up a second location that was unplugged or full last time.
  const state = readLocationState(getLibraryLocation().dir)
  const newest = listBackups(backupFolder())[0]
  if (state.path && newest && newest.id !== state.lastCopiedId) void copyToSecondLocation()
  if (!isAutoBackupEnabled() || inFlight) return
  if (!isDailyDue(newestDailyAt(), new Date())) return
  try {
    await backUp('daily')
  } catch (err) {
    console.error('[backup] daily backup threw:', err)
  }
}

// `send` tells the renderer to re-read the status (Settings > Backup).
export function startDailyBackups(send: () => void): void {
  notify = send
  if (timer) return
  setTimeout(() => void dailyTick(), FIRST_CHECK_DELAY_MS).unref()
  timer = setInterval(() => void dailyTick(), CHECK_EVERY_MS)
  timer.unref()
}

// Manual copies only: daily ones are pruned by the schedule. Moved to the
// Trash rather than deleted outright, so a mistaken click can be undone.
export async function deleteManualBackup(id: string): Promise<{ ok: boolean; error?: string }> {
  const dir = backupFolder()
  const entry = listBackups(dir).find((b) => b.id === id)
  if (!entry) return { ok: false, error: 'That backup no longer exists.' }
  if (entry.kind !== 'manual')
    return { ok: false, error: 'Daily backups are removed automatically.' }
  try {
    await shell.trashItem(entry.path)
    await shell.trashItem(join(dir, `${entry.id}.json`))
  } catch {
    // No Trash available (some Linux setups): fall back to removing them.
    deleteBackupFiles(entry, dir)
  }
  notify()
  return { ok: true }
}

export async function revealBackupFolder(): Promise<void> {
  const dir = backupFolder()
  const newest = listBackups(dir)[0]
  if (newest) shell.showItemInFolder(newest.path)
  else await shell.openPath(getLibraryLocation().dir)
}

// ── Restore ──────────────────────────────────────────────────────────────
// The renderer names a backup by its id in the list, or by a one-time token
// for a file the DJ picked in main's own file dialog. It never sends a path.

const pickedFiles = new Map<string, string>()

export interface RestorePreview {
  ok: boolean
  error?: string
  newer?: boolean
  ref: string
  createdAt: string | null
  kind: BackupKind | 'file'
  tracks: number
  crates: number
  current: { tracks: number; crates: number }
}

function resolveRef(
  ref: string
): { path: string; createdAt: string | null; kind: RestorePreview['kind'] } | null {
  const picked = pickedFiles.get(ref)
  if (picked) {
    const known = listBackups(backupFolder()).find((b) => b.path === picked)
    return { path: picked, createdAt: known?.createdAt ?? null, kind: known?.kind ?? 'file' }
  }
  const entry = listBackups(backupFolder()).find((b) => b.id === ref)
  return entry ? { path: entry.path, createdAt: entry.createdAt, kind: entry.kind } : null
}

export function previewRestore(ref: string): RestorePreview {
  const current = getLibraryCounts()
  const target = resolveRef(ref)
  const base = { ref, current, createdAt: target?.createdAt ?? null, kind: target?.kind ?? 'file' }
  if (!target) {
    return { ...base, ok: false, error: 'That backup no longer exists.', tracks: 0, crates: 0 }
  }
  const check = checkForRestore(target.path)
  return {
    ...base,
    ok: check.ok,
    error: check.error,
    newer: check.newer,
    tracks: check.tracks ?? 0,
    crates: check.crates ?? 0
  }
}

// A backup kept anywhere: another drive, a folder copied from an old
// computer. Returns a preview, or null if the DJ cancelled.
export async function pickBackupFile(): Promise<RestorePreview | null> {
  const owner = BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    title: 'Choose a DeepCrated backup',
    defaultPath: backupFolder(),
    filters: [{ name: 'DeepCrated backup', extensions: ['db'] }],
    properties: ['openFile']
  }
  const picked = await (owner
    ? dialog.showOpenDialog(owner, options)
    : dialog.showOpenDialog(options))
  if (picked.canceled || picked.filePaths.length === 0) return null
  return previewPickedFile(picked.filePaths[0])
}

// A file chosen in main's dialog, held under a one-time token. Exported for
// the headless tests, which cannot click a dialog; never reachable over IPC.
export function previewPickedFile(path: string): RestorePreview {
  const ref = `file:${randomUUID()}`
  pickedFiles.set(ref, path)
  return previewRestore(ref)
}

// Saves the current library as a pre-restore backup (the undo), asks for
// the swap, and restarts. Refuses if the undo copy cannot be made: a
// restore is never done without one when the library can be read.
export async function prepareRestore(ref: string): Promise<{ ok: boolean; error?: string }> {
  const target = resolveRef(ref)
  if (!target) return { ok: false, error: 'That backup no longer exists.' }
  const check = checkForRestore(target.path)
  if (!check.ok) return { ok: false, error: check.error }

  const libraryDir = getLibraryLocation().dir
  const requested = await requestRestore(libraryDir, target.path, {
    backupCreatedAt: target.createdAt,
    undoBackupId: null
  })
  if (!requested.ok) return requested

  // A backup from a second location brings its covers along (a new
  // computer has none). A cover that cannot be copied shows as a blank
  // square; it never stops the restore.
  try {
    const covers = await restoreCovers(target.path, join(libraryDir, 'artwork'))
    if (covers.copied || covers.missing) console.log('[restore] covers', covers)
  } catch (err) {
    console.warn('[restore] could not copy covers:', err)
  }

  const undo = await backUp('pre-restore')
  if (undo.status !== 'created' || !undo.id) {
    cancelPendingRestore(libraryDir)
    return {
      ok: false,
      error:
        undo.status === 'skipped-low-space'
          ? 'There is not enough free disk space to save your current library first. Nothing was changed.'
          : `Your current library could not be saved first, so nothing was changed. ${undo.error ?? ''}`.trim()
    }
  }
  setPendingUndo(libraryDir, undo.id)
  return { ok: true }
}

// Settings' Restore and restart.
export async function restoreBackup(ref: string): Promise<{ ok: boolean; error?: string }> {
  const prepared = await prepareRestore(ref)
  if (!prepared.ok) return prepared
  const libraryDir = getLibraryLocation().dir
  // Quit normally (watchers stop, stats flush) and start again; boot.ts
  // does the swap before the library opens.
  app.relaunch()
  app.quit()
  setTimeout(() => {
    // If something cancelled the quit, drop the request rather than leave
    // it to surprise the DJ at some later start.
    cancelPendingRestore(libraryDir)
    notify()
  }, 60_000).unref()
  return { ok: true }
}

export function dismissRestoreNotice(): void {
  updateRestoreResult(getLibraryLocation().dir, { dismissed: true })
  notify()
}

// A rescan after a restore can bring back what the restore undid: it
// re-reads every music file changed since the backup and replaces the
// restored title, artist, album, genre, BPM and key with what is in the
// file. Before the first rescan after a restore, say so and let the DJ
// stop. True means go ahead.
export async function confirmRescanAfterRestore(): Promise<boolean> {
  const libraryDir = getLibraryLocation().dir
  const result = readRestoreResult(libraryDir)
  if (!result || result.status !== 'restored' || result.rescanWarned) return true
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Rescan anyway', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'A rescan may undo part of your restore',
    detail:
      'Your music files were not changed by the restore. A rescan re-reads every file changed ' +
      'since the backup was made and replaces the restored title, artist, album, genre, BPM ' +
      'and key with what is in the file. Crates, energy ratings and other DeepCrated-only ' +
      'details are not affected.'
  }
  const owner = BrowserWindow.getFocusedWindow()
  const answer = await (owner
    ? dialog.showMessageBox(owner, options)
    : dialog.showMessageBox(options))
  if (answer.response !== 0) return false
  updateRestoreResult(libraryDir, { rescanWarned: true })
  return true
}

// ── Second location ──────────────────────────────────────────────────────

let copying: Promise<void> | null = null

function locationStatus(): LocationStatus {
  const libraryDir = getLibraryLocation().dir
  const state = readLocationState(libraryDir)
  let sameDrive = false
  if (state.path && existsSync(state.path)) {
    try {
      sameDrive = statSync(state.path).dev === statSync(libraryDir).dev
    } catch {
      sameDrive = false
    }
  }
  return {
    path: state.path,
    sameDrive,
    copying: copying !== null,
    lastCopyAt: state.lastCopyAt,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt
  }
}

function updateLocation(patch: Partial<LocationState>): void {
  const libraryDir = getLibraryLocation().dir
  writeLocationState(libraryDir, { ...readLocationState(libraryDir), ...patch })
}

// Copies any local backups the second location lacks, and new covers. One
// run at a time; a call while one runs is folded into it.
export function copyToSecondLocation(): Promise<void> {
  if (copying) return copying
  const run = (async (): Promise<void> => {
    const libraryDir = getLibraryLocation().dir
    const state = readLocationState(libraryDir)
    if (!state.path) return
    const result = await mirrorBackups({
      localBackupDir: backupFolder(),
      localArtworkDir: join(libraryDir, 'artwork'),
      picked: state.path
    })
    const now = new Date().toISOString()
    // Keeps the time the trouble started, so Settings can say "since".
    const failing = (message: string): Partial<LocationState> => ({
      lastError: message,
      lastErrorAt: state.lastError ? (state.lastErrorAt ?? now) : now
    })
    if (result.status === 'ok') {
      updateLocation({
        lastCopyAt: now,
        lastCopiedId: result.newestId,
        lastError: null,
        lastErrorAt: null
      })
    } else if (result.status === 'unreachable') {
      updateLocation(failing('not-connected'))
    } else if (result.status === 'skipped-low-space') {
      updateLocation(failing('low-space'))
    } else {
      console.error('[backup] copy to second location failed:', result.error)
      updateLocation(failing(result.error))
    }
  })()
  copying = run
  notify()
  return run.finally(() => {
    copying = null
    notify()
  })
}

// Picks the second location with main's own folder dialog.
export async function chooseSecondLocation(): Promise<{
  ok: boolean
  cancelled?: boolean
  error?: string
}> {
  const owner = BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    title: 'Choose where to keep a second copy of your backups',
    buttonLabel: 'Use this folder',
    properties: ['openDirectory', 'createDirectory']
  }
  const picked = await (owner
    ? dialog.showOpenDialog(owner, options)
    : dialog.showOpenDialog(options))
  if (picked.canceled || picked.filePaths.length === 0) return { ok: false, cancelled: true }
  const libraryDir = getLibraryLocation().dir
  const folder = picked.filePaths[0]
  const check = checkLocation(folder, libraryDir)
  if (!check.ok) return { ok: false, error: check.error }
  updateLocation({
    path: folder,
    asked: true,
    lastCopiedId: null,
    lastError: null,
    lastErrorAt: null
  })
  // Nothing to copy yet on a brand-new library: make the first backup now
  // so the second location is useful straight away.
  if (listBackups(backupFolder()).length === 0) void backUp('manual')
  else void copyToSecondLocation()
  return { ok: true }
}

// Stops copying there. What is already there stays.
export function clearSecondLocation(): void {
  updateLocation({ path: null, lastCopiedId: null, lastError: null, lastErrorAt: null })
  notify()
}

// Asked once, after an import, when the library has tracks and no second
// location is set. Answering marks it asked, whatever the DJ then does.
export function shouldSuggestSecondLocation(): boolean {
  const state = readLocationState(getLibraryLocation().dir)
  if (state.path || state.asked) return false
  if (getLibraryCounts().tracks === 0) return false
  updateLocation({ asked: true })
  return true
}
