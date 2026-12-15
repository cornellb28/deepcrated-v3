// ── Restoring a backup: the file swap ────────────────────────────────────
// A restore replaces library.db with a backup while the library is closed,
// so it runs in boot.ts before db.ts opens anything. Free of electron and of
// db.ts for that reason (and so unit tests can drive every step).
//
// The flow:
//   1. requestRestore() (app running, or the startup error screen) checks
//      the backup, copies it to restore-incoming.db beside the library and
//      writes restore-pending.json. The app then restarts.
//   2. On the next start, applyPendingRestore() moves the current library
//      aside (library-previous.db, with its -wal), puts the backup in its
//      place, and carries over what is private to this computer (the
//      anonymous-stats choice, install id and queue).
//   3. boot.ts opens the library. Once it has opened, confirmRestoreOpened()
//      finishes up. If it did not open, the next start finds the restore
//      still unconfirmed and rollBack() puts the previous library back.
//
// Every step is a rename or a fresh file, and each start works out where an
// interrupted restore got to from the files on disk, so a crash or force
// quit at any point leaves a library that opens: either the backup or the
// one it was replacing. The outcome is written to restore-result.json for
// Settings to show.
//
// Never touches a music file.

import Database from 'better-sqlite3'
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { DELIMITER_MIGRATION_VERSION } from '../syncSchema'
import { checkBackupFile, sha256File, type CheckResult } from './core'

// The newest library version (user_version) this app writes. A backup from
// a newer app may hold things this one would misread or drop. Keep in step
// with the last migration in syncSchema.ts.
export const LIBRARY_SCHEMA_VERSION = DELIMITER_MIGRATION_VERSION

const PENDING = 'restore-pending.json'
const RESULT = 'restore-result.json'
const INCOMING = 'restore-incoming.db'
const LIBRARY = 'library.db'
const PREVIOUS = 'library-previous.db'

export interface PendingRestore {
  // What the DJ chose, for the result message.
  backupCreatedAt: string | null
  tracks: number
  crates: number
  sha256: string
  // The pre-restore backup made of the library being replaced; the undo.
  // Null from the startup error screen, where the library could not be read.
  undoBackupId: string | null
  requestedAt: string
  // 'requested' until the files are swapped; 'swapped' until the restored
  // library has opened once.
  state: 'requested' | 'swapped'
}

export interface RestoreResult {
  status: 'restored' | 'rolled-back' | 'refused'
  at: string
  backupCreatedAt: string | null
  undoBackupId: string | null
  error?: string
  // Where a library that could not be opened was kept, if one was.
  keptPreviousAs?: string
  // Set once the DJ has been warned before their first rescan.
  rescanWarned?: boolean
  // Set once the DJ has closed the notice in Settings.
  dismissed?: boolean
}

function writeJsonAtomic(path: string, value: unknown): void {
  writeFileSync(`${path}.partial`, JSON.stringify(value, null, 2))
  renameSync(`${path}.partial`, path)
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

function remove(path: string): void {
  rmSync(path, { force: true })
}

// Moves a database file with its -wal and drops its -shm (SQLite rebuilds
// that). The -wal goes first: it holds writes not yet in the main file. A
// -wal already at the destination is left alone: it is this file's own,
// moved by an attempt that stopped before moving the main file.
function moveDatabase(from: string, to: string): void {
  if (existsSync(`${from}-wal`)) renameSync(`${from}-wal`, `${to}-wal`)
  remove(`${from}-shm`)
  remove(`${to}-shm`)
  if (existsSync(from)) renameSync(from, to)
}

function removeDatabase(path: string): void {
  for (const p of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) remove(p)
}

// ── Checking ─────────────────────────────────────────────────────────────

export interface RestoreCheck extends CheckResult {
  newer?: boolean
}

export function checkForRestore(path: string): RestoreCheck {
  const check = checkBackupFile(path)
  if (!check.ok) return check
  if ((check.schemaVersion ?? 0) > LIBRARY_SCHEMA_VERSION) {
    return {
      ...check,
      ok: false,
      newer: true,
      error: 'This backup was made by a newer version of DeepCrated. Update the app to restore it.'
    }
  }
  return check
}

// ── Step 1: ask for a restore ────────────────────────────────────────────

export async function requestRestore(
  libraryDir: string,
  backupPath: string,
  info: { backupCreatedAt: string | null; undoBackupId: string | null; now?: Date }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const check = checkForRestore(backupPath)
  if (!check.ok) return { ok: false, error: check.error ?? 'This backup cannot be restored.' }

  // A copy of its own, so a backup on a drive that is then unplugged, or
  // one pruned before the restart, cannot pull the file out from under it.
  const incoming = join(libraryDir, INCOMING)
  removeDatabase(incoming)
  try {
    copyFileSync(backupPath, incoming)
    const copied = checkForRestore(incoming)
    if (!copied.ok) throw new Error(copied.error ?? 'The copied backup did not pass its check.')
    const pending: PendingRestore = {
      backupCreatedAt: info.backupCreatedAt,
      tracks: check.tracks ?? 0,
      crates: check.crates ?? 0,
      sha256: await sha256File(incoming),
      undoBackupId: info.undoBackupId,
      requestedAt: (info.now ?? new Date()).toISOString(),
      state: 'requested'
    }
    writeJsonAtomic(join(libraryDir, PENDING), pending)
    return { ok: true }
  } catch (err) {
    removeDatabase(incoming)
    return { ok: false, error: (err as Error).message }
  }
}

// Records the undo backup once it exists. The request is made first, which
// copies the chosen backup aside: making the undo copy prunes old copies,
// and the chosen one could be among them.
export function setPendingUndo(libraryDir: string, undoBackupId: string): void {
  const path = join(libraryDir, PENDING)
  const pending = readJson<PendingRestore>(path)
  if (pending && pending.state === 'requested') writeJsonAtomic(path, { ...pending, undoBackupId })
}

export function hasPendingRestore(libraryDir: string): boolean {
  return existsSync(join(libraryDir, PENDING))
}

// Drops a request that has not been applied yet (the restart was cancelled).
export function cancelPendingRestore(libraryDir: string): void {
  const pending = readJson<PendingRestore>(join(libraryDir, PENDING))
  if (pending && pending.state !== 'requested') return
  remove(join(libraryDir, PENDING))
  removeDatabase(join(libraryDir, INCOMING))
}

// ── Step 2: the swap, before the library opens ───────────────────────────

export type BootRestoreAction = 'none' | 'swapped' | 'rolled-back' | 'refused'

export async function applyPendingRestore(
  libraryDir: string,
  now: Date = new Date()
): Promise<BootRestoreAction> {
  const pendingPath = join(libraryDir, PENDING)
  if (!existsSync(pendingPath)) return 'none'
  const pending = readJson<PendingRestore>(pendingPath)
  const library = join(libraryDir, LIBRARY)
  const previous = join(libraryDir, PREVIOUS)
  const incoming = join(libraryDir, INCOMING)

  if (!pending) {
    // Unreadable request: never swap on it. Put back anything moved aside.
    rollBack(libraryDir, null, 'The restore request was damaged.', now)
    return 'rolled-back'
  }

  // Swapped last time but never confirmed as opened: the restored library
  // did not open (or the app was stopped first). Put the previous one back.
  if (pending.state === 'swapped') {
    rollBack(libraryDir, pending, 'The restored library did not open.', now, true)
    return 'rolled-back'
  }

  // 'requested'. Work out from the files how far an earlier attempt got.
  const incomingReady = existsSync(incoming)
  if (!existsSync(previous)) {
    // Nothing moved yet. The incoming copy must still be the one checked.
    const valid =
      incomingReady &&
      checkForRestore(incoming).ok &&
      (await sha256File(incoming)) === pending.sha256
    if (!valid) {
      removeDatabase(incoming)
      remove(pendingPath)
      writeResult(libraryDir, {
        status: 'refused',
        at: now.toISOString(),
        backupCreatedAt: pending.backupCreatedAt,
        undoBackupId: pending.undoBackupId,
        error: 'The backup copy waiting to be restored was missing or damaged. Nothing was changed.'
      })
      return 'refused'
    }
    // Also finishes a move that stopped after the -wal (see moveDatabase).
    moveDatabase(library, previous)
  }

  if (!existsSync(library)) {
    if (!incomingReady) {
      rollBack(libraryDir, pending, 'The backup copy waiting to be restored was missing.', now)
      return 'rolled-back'
    }
    renameSync(incoming, library)
  }

  try {
    // Opening the restored file is the real test here; a carry-over that
    // fails on its own (a damaged previous library) is skipped inside.
    carryOverLocalState(library, previous)
  } catch (err) {
    rollBack(
      libraryDir,
      pending,
      `Could not finish the restore: ${(err as Error).message}`,
      now,
      true
    )
    return 'rolled-back'
  }
  writeJsonAtomic(pendingPath, { ...pending, state: 'swapped' } satisfies PendingRestore)
  return 'swapped'
}

// What belongs to this computer rather than to the library: the anonymous
// stats choice (consent_events), the install id and upload bookkeeping
// (app_settings keys starting stats_), and the queue of events not yet sent.
// The restored library takes these from the library it replaces, so a
// restore neither changes the DJ's choice nor re-sends old events. Only
// tables and columns both files have are touched.
const LOCAL_TABLES = ['consent_events', 'stats_queue']

function carryOverLocalState(library: string, previous: string): void {
  const db = new Database(library)
  try {
    // Throws if the restored file cannot be used: the caller rolls back.
    db.pragma('quick_check')
    if (!existsSync(previous)) return
    db.pragma('foreign_keys = OFF')
    try {
      db.prepare('ATTACH DATABASE ? AS prev').run(previous)
    } catch (err) {
      console.warn('[restore] previous library unreadable; nothing carried over:', err)
      return
    }
    try {
      copyLocalRows(db)
    } catch (err) {
      // A damaged previous library: the restored one keeps its own copy of
      // these rather than the restore failing.
      console.warn('[restore] could not carry over local stats state:', err)
    } finally {
      db.exec('DETACH DATABASE prev')
    }
  } finally {
    db.close()
  }
}

function copyLocalRows(db: Database.Database): void {
  const tablesIn = (schema: string): Set<string> =>
    new Set(
      (
        db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table'`).all() as {
          name: string
        }[]
      ).map((r) => r.name)
    )
  const mine = tablesIn('main')
  const theirs = tablesIn('prev')
  const cols = (schema: string, table: string): string[] =>
    (db.prepare(`PRAGMA ${schema}.table_info(${table})`).all() as { name: string }[]).map(
      (c) => c.name
    )
  const copy = (table: string, where = ''): void => {
    if (!theirs.has(table)) return
    const prevCols = cols('prev', table)
    const list = cols('main', table)
      .filter((c) => prevCols.includes(c))
      .map((c) => `"${c}"`)
      .join(', ')
    db.exec(`INSERT INTO main.${table} (${list}) SELECT ${list} FROM prev.${table} ${where}`)
  }
  const statsKeys = `WHERE key LIKE 'stats\\_%' ESCAPE '\\'`

  db.transaction(() => {
    for (const table of LOCAL_TABLES) {
      if (!mine.has(table)) continue
      db.exec(`DELETE FROM main.${table}`)
      copy(table)
    }
    if (mine.has('stats_queue')) {
      // Queue rows point at tracks and crates of the other library.
      db.exec(`UPDATE main.stats_queue SET track_id = NULL
                 WHERE track_id IS NOT NULL AND track_id NOT IN (SELECT id FROM main.tracks)`)
      db.exec(`UPDATE main.stats_queue SET crate_id = NULL
                 WHERE crate_id IS NOT NULL AND crate_id NOT IN (SELECT id FROM main.crates)`)
    }
    if (mine.has('app_settings')) {
      db.exec(`DELETE FROM main.app_settings ${statsKeys}`)
      copy('app_settings', statsKeys)
    }
  })()
}

// ── Step 3: after the library opened ─────────────────────────────────────

// Called by boot.ts once db.ts has opened the restored library. The library
// it replaced is deleted when a pre-restore backup of it exists (that backup
// is the undo); otherwise (startup error screen) it is kept beside the
// library under a dated name, never deleted.
export function confirmRestoreOpened(libraryDir: string, now: Date = new Date()): void {
  const pendingPath = join(libraryDir, PENDING)
  const pending = readJson<PendingRestore>(pendingPath)
  if (!pending || pending.state !== 'swapped') return
  const previous = join(libraryDir, PREVIOUS)
  let keptPreviousAs: string | undefined
  if (existsSync(previous)) {
    if (pending.undoBackupId) {
      removeDatabase(previous)
    } else {
      keptPreviousAs = `library-before-restore-${now.toISOString().replace(/[:.]/g, '-')}.db`
      moveDatabase(previous, join(libraryDir, keptPreviousAs))
    }
  }
  writeResult(libraryDir, {
    status: 'restored',
    at: now.toISOString(),
    backupCreatedAt: pending.backupCreatedAt,
    undoBackupId: pending.undoBackupId,
    keptPreviousAs
  })
  remove(pendingPath)
}

// `libraryIsRestored`: library.db is (or may be) the restored copy. It is
// removed then even with nothing to put back, so a backup that will not
// open cannot stop the app starting. It is only ever a copy: the backup
// itself stays in the backups folder.
function rollBack(
  libraryDir: string,
  pending: PendingRestore | null,
  error: string,
  now: Date,
  libraryIsRestored = false
): void {
  const library = join(libraryDir, LIBRARY)
  const previous = join(libraryDir, PREVIOUS)
  if (existsSync(previous)) {
    removeDatabase(library)
    moveDatabase(previous, library)
  } else if (libraryIsRestored) {
    removeDatabase(library)
  }
  // Otherwise nothing was moved aside and library.db is still the original.
  removeDatabase(join(libraryDir, INCOMING))
  remove(join(libraryDir, PENDING))
  writeResult(libraryDir, {
    status: 'rolled-back',
    at: now.toISOString(),
    backupCreatedAt: pending?.backupCreatedAt ?? null,
    undoBackupId: pending?.undoBackupId ?? null,
    error
  })
}

// ── The outcome, for Settings ────────────────────────────────────────────

function writeResult(libraryDir: string, result: RestoreResult): void {
  writeJsonAtomic(join(libraryDir, RESULT), result)
}

export function readRestoreResult(libraryDir: string): RestoreResult | null {
  return readJson<RestoreResult>(join(libraryDir, RESULT))
}

export function updateRestoreResult(libraryDir: string, patch: Partial<RestoreResult>): void {
  const current = readRestoreResult(libraryDir)
  if (current) writeResult(libraryDir, { ...current, ...patch })
}
