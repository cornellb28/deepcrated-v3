// ── Local library backups: wired to the real library ─────────────────────
// The daily schedule, Back up now, and what Settings shows. Free, offline and
// on for everyone by default; the DJ can switch daily copies off. Copies go
// to a folder beside the library (userData/cratecloud/backups).
//
// Imports db.ts, so it loads with index.ts (after the launch screen), never
// from boot.ts.

import { app, shell } from 'electron'
import { existsSync, statSync } from 'fs'
import { join } from 'path'
import { backupLibraryTo, getLibraryLocation, getSetting, setSetting } from '../db'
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

// Absent means on. Only an explicit 'off' turns daily copies off.
export const BACKUP_AUTO_SETTING_KEY = 'backup_auto'

const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000
const CHECK_EVERY_MS = 30 * 60 * 1000

export interface BackupOutcome {
  at: string
  kind: BackupKind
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
    lastOutcome
  }
}

function newestDailyAt(): Date | null {
  const newest = listBackups(backupFolder()).find((b) => b.kind === 'daily')
  const onDisk = newest ? new Date(newest.createdAt) : null
  if (!onDisk) return lastDailyCheckAt
  if (!lastDailyCheckAt) return onDisk
  return onDisk > lastDailyCheckAt ? onDisk : lastDailyCheckAt
}

async function dailyTick(): Promise<void> {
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
