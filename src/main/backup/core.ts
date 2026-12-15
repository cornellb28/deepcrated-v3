// ── Local library backups: the parts that need no Electron ────────────────
// Making, checking, listing and pruning backups of the library database.
// Kept free of electron and of db.ts so unit tests can drive it against a
// throwaway database; runtime.ts wires it to the real library.
//
// A backup is two files side by side in the backups folder:
//   library-<stamp>-<kind>.db    a standalone copy of library.db
//   library-<stamp>-<kind>.json  its details (see BackupDetails)
// The .db is written under a temporary name, checked, and only then given
// its real name. The .json is written last, so a backup without one is
// never listed, and a half-written copy is never mistaken for a backup.
//
// Music files are never read or written here.

import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'

export const BACKUP_FORMAT = 'deepcrated-backup'
export const BACKUP_FORMAT_VERSION = 1

// 'daily' copies are made by the schedule and pruned by keepPlan; 'manual'
// ones (Back up now) stay until the DJ deletes them; 'pre-restore' ones are
// the library as it was just before a restore (the undo), last 3 kept.
export type BackupKind = 'daily' | 'manual' | 'pre-restore'

export interface BackupDetails {
  format: typeof BACKUP_FORMAT
  formatVersion: number
  kind: BackupKind
  createdAt: string // ISO time
  appVersion: string
  schemaVersion: number // the library's user_version when it was copied
  tracks: number
  crates: number
  bytes: number
  sha256: string
  file: string // the .db file's name, in the same folder
}

export interface BackupEntry extends BackupDetails {
  id: string // the shared file stem, e.g. library-2026-12-14T20-31-05-123Z-daily
  path: string // full path of the .db
}

// Tables every DeepCrated library has had since before backups existed.
// A file without them is not a DeepCrated library.
const REQUIRED_TABLES = ['tracks', 'crates', 'app_settings']

export interface CheckResult {
  ok: boolean
  error?: string
  schemaVersion?: number
  tracks?: number
  crates?: number
}

// Opens a copy and confirms it is a whole, readable DeepCrated library.
// Read-only: used on finished backups. (finishCopy below does the same
// checks on a fresh copy while it can still change its journal mode.)
export function checkBackupFile(path: string): CheckResult {
  let copy: Database.Database | null = null
  try {
    copy = new Database(path, { readonly: true, fileMustExist: true })
    return inspect(copy)
  } catch (err) {
    return { ok: false, error: describeOpenError(err) }
  } finally {
    copy?.close()
  }
}

function inspect(copy: Database.Database): CheckResult {
  const check = copy.pragma('quick_check', { simple: true })
  if (check !== 'ok') return { ok: false, error: 'The backup file is damaged.' }
  const tables = new Set(
    (
      copy.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as {
        name: string
      }[]
    ).map((r) => r.name)
  )
  if (!REQUIRED_TABLES.every((t) => tables.has(t))) {
    return { ok: false, error: 'This file is not a DeepCrated library.' }
  }
  const count = (table: string): number =>
    (copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  return {
    ok: true,
    schemaVersion: Number(copy.pragma('user_version', { simple: true })),
    tracks: count('tracks'),
    crates: count('crates')
  }
}

function describeOpenError(err: unknown): string {
  const code = (err as { code?: string }).code
  if (code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT') {
    return 'The backup file is damaged or is not a DeepCrated library.'
  }
  return (err as Error).message
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

// ── Making a backup ──────────────────────────────────────────────────────

export interface CreateBackupOptions {
  dir: string
  kind: BackupKind
  appVersion: string
  // Copies the live library to `dest`. In the app this is better-sqlite3's
  // own backup(), which takes a consistent copy while the library is in use.
  copyTo: (dest: string) => Promise<unknown>
  // Size of the live library, for the free-space check.
  sourceBytes: number
  now?: Date
  // Bytes that must be left free on the backup drive after the copy.
  reserveBytes?: number
  // For daily copies: skip if the copy is identical to the newest backup.
  // Byte-identical, so it only catches a library untouched since that copy
  // in the same session: each launch's startup seeding (INSERT OR IGNORE on
  // boards and tags) advances AUTOINCREMENT counters and changes the file.
  skipIfUnchanged?: boolean
  freeBytes?: (dir: string) => number
}

export type CreateBackupResult =
  | { status: 'created'; backup: BackupEntry }
  | { status: 'unchanged'; latest: BackupEntry }
  | { status: 'skipped-low-space'; freeBytes: number; neededBytes: number }
  | { status: 'failed'; error: string }

// Half a gigabyte, plus room for the copy itself: a backup must never be the
// thing that fills the drive.
export const DEFAULT_RESERVE_BYTES = 500 * 1024 * 1024

export function freeBytesAt(dir: string): number {
  const s = statfsSync(dir)
  return Number(s.bavail) * Number(s.bsize)
}

export async function createBackup(opts: CreateBackupOptions): Promise<CreateBackupResult> {
  const now = opts.now ?? new Date()
  mkdirSync(opts.dir, { recursive: true })
  removeLeftovers(opts.dir)

  const needed = opts.sourceBytes * 2 + (opts.reserveBytes ?? DEFAULT_RESERVE_BYTES)
  const free = (opts.freeBytes ?? freeBytesAt)(opts.dir)
  if (free < needed) return { status: 'skipped-low-space', freeBytes: free, neededBytes: needed }

  const id = `library-${now.toISOString().replace(/[:.]/g, '-')}-${opts.kind}`
  const finalPath = join(opts.dir, `${id}.db`)
  const partialPath = `${finalPath}.partial`

  try {
    await opts.copyTo(partialPath)
    const checked = finishCopy(partialPath)
    if (!checked.ok) {
      safeUnlink(partialPath)
      return { status: 'failed', error: checked.error ?? 'The copy did not pass its check.' }
    }
    const sha256 = await sha256File(partialPath)

    if (opts.skipIfUnchanged) {
      const latest = listBackups(opts.dir)[0]
      if (latest && latest.sha256 === sha256) {
        safeUnlink(partialPath)
        return { status: 'unchanged', latest }
      }
    }

    renameSync(partialPath, finalPath)
    const details: BackupDetails = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      kind: opts.kind,
      createdAt: now.toISOString(),
      appVersion: opts.appVersion,
      schemaVersion: checked.schemaVersion!,
      tracks: checked.tracks!,
      crates: checked.crates!,
      bytes: statSync(finalPath).size,
      sha256,
      file: `${id}.db`
    }
    const jsonPath = join(opts.dir, `${id}.json`)
    writeFileSync(`${jsonPath}.partial`, JSON.stringify(details, null, 2))
    renameSync(`${jsonPath}.partial`, jsonPath)
    return { status: 'created', backup: { ...details, id, path: finalPath } }
  } catch (err) {
    safeUnlink(partialPath)
    safeUnlink(finalPath)
    return { status: 'failed', error: (err as Error).message }
  }
}

// Turns a fresh copy into a standalone single file and checks it. The live
// library runs in WAL mode and the copy inherits that flag; switching the
// copy back to a rollback journal means it never needs -wal/-shm files
// beside it and can be opened read-only anywhere, including from a folder
// the app cannot write to.
function finishCopy(path: string): CheckResult {
  let copy: Database.Database | null = null
  try {
    copy = new Database(path, { fileMustExist: true })
    copy.pragma('journal_mode = DELETE')
    return inspect(copy)
  } catch (err) {
    return { ok: false, error: describeOpenError(err) }
  } finally {
    copy?.close()
  }
}

// A crash or a full drive mid-backup leaves *.partial files behind.
function removeLeftovers(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.partial')) safeUnlink(join(dir, name))
  }
}

function safeUnlink(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch {
    // Best effort; removeLeftovers gets another chance next time.
  }
}

// ── Listing ──────────────────────────────────────────────────────────────

function isDetails(value: unknown): value is BackupDetails {
  const v = value as Partial<BackupDetails> | null
  return (
    !!v &&
    v.format === BACKUP_FORMAT &&
    typeof v.formatVersion === 'number' &&
    (v.kind === 'daily' || v.kind === 'manual' || v.kind === 'pre-restore') &&
    typeof v.createdAt === 'string' &&
    !Number.isNaN(Date.parse(v.createdAt)) &&
    typeof v.file === 'string' &&
    typeof v.sha256 === 'string'
  )
}

// Newest first. Only complete backups: details that parse, and the .db they
// name still present. Anything else in the folder is ignored, not deleted.
export function listBackups(dir: string): BackupEntry[] {
  if (!existsSync(dir)) return []
  const out: BackupEntry[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    let details: unknown
    try {
      details = JSON.parse(readFileSync(join(dir, name), 'utf8'))
    } catch {
      continue
    }
    if (!isDetails(details)) continue
    // The .db must be the one beside this .json: never follow a path out.
    const id = name.slice(0, -'.json'.length)
    if (details.file !== `${id}.db`) continue
    const path = join(dir, details.file)
    if (!existsSync(path)) continue
    out.push({ ...details, id, path })
  }
  return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
}

export function deleteBackupFiles(entry: BackupEntry, dir: string): void {
  safeUnlink(join(dir, `${entry.id}.json`))
  safeUnlink(join(dir, `${entry.id}.db`))
}

// ── Keeping ──────────────────────────────────────────────────────────────
// Daily copies: the newest one from each of the last 7 days, then the newest
// one from each of the 4 weeks before that. The last 3 pre-restore copies.
// Manual copies are always kept, and so is the newest backup of any kind,
// whatever its age.
//
// Days and weeks are fixed calendar buckets (local time), not windows that
// slide with `now`: a kept copy never loses its place to a newer one merely
// because time moved on, so copies age through the weekly slots instead of
// each slot only ever holding the youngest.

export const KEEP_DAILY_DAYS = 7
export const KEEP_WEEKLY_WEEKS = 4
export const KEEP_PRE_RESTORE = 3

const DAY_MS = 24 * 60 * 60 * 1000

function localDayNumber(t: Date): number {
  return Math.floor(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / DAY_MS)
}

export function keepPlan(
  backups: Pick<BackupEntry, 'id' | 'kind' | 'createdAt'>[],
  now: Date
): { keep: Set<string>; remove: Set<string> } {
  const keep = new Set<string>()
  const today = localDayNumber(now)
  const newestFirst = [...backups].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  if (newestFirst[0]) keep.add(newestFirst[0].id)

  const daysTaken = new Set<number>()
  const weeksTaken = new Set<number>()
  let preRestoreKept = 0
  for (const b of newestFirst) {
    if (b.kind === 'pre-restore') {
      if (preRestoreKept < KEEP_PRE_RESTORE) {
        preRestoreKept++
        keep.add(b.id)
      }
      continue
    }
    if (b.kind !== 'daily') {
      keep.add(b.id)
      continue
    }
    const day = localDayNumber(new Date(b.createdAt))
    const age = today - day
    if (age < KEEP_DAILY_DAYS) {
      // Includes copies dated in the future (a clock that was wrong): kept.
      if (!daysTaken.has(day)) {
        daysTaken.add(day)
        keep.add(b.id)
      }
      continue
    }
    const week = Math.floor(day / 7)
    if (!weeksTaken.has(week) && weeksTaken.size < KEEP_WEEKLY_WEEKS) {
      weeksTaken.add(week)
      keep.add(b.id)
    }
  }
  const remove = new Set(backups.map((b) => b.id).filter((id) => !keep.has(id)))
  return { keep, remove }
}

export function pruneBackups(dir: string, now: Date): string[] {
  const all = listBackups(dir)
  const { remove } = keepPlan(all, now)
  for (const b of all) if (remove.has(b.id)) deleteBackupFiles(b, dir)
  return [...remove]
}

// ── Schedule ─────────────────────────────────────────────────────────────
// A daily copy is due when none has been made (or found unchanged) yet on
// today's local calendar date. Calendar days rather than "24 hours since":
// someone who opens the app at 9am one day and 8am the next still gets both.

export function isDailyDue(lastDailyAt: Date | null, now: Date): boolean {
  if (!lastDailyAt) return true
  return localDayNumber(lastDailyAt) !== localDayNumber(now)
}

// Every cover hash named by a backup in `dir`. A cleanup of unused covers
// must keep these too, or restoring an older backup brings back tracks
// with blank covers. A backup that cannot be read is skipped.
export function artworkHashesInBackups(dir: string): Set<string> {
  const hashes = new Set<string>()
  for (const b of listBackups(dir)) {
    let copy: Database.Database | null = null
    try {
      copy = new Database(b.path, { readonly: true, fileMustExist: true })
      for (const row of copy
        .prepare(`SELECT DISTINCT artwork_hash AS h FROM tracks WHERE artwork_hash IS NOT NULL`)
        .all() as { h: string }[]) {
        hashes.add(row.h)
      }
    } catch {
      // Unreadable backup: nothing to add.
    } finally {
      copy?.close()
    }
  }
  return hashes
}
