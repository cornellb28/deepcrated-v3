import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { makeTempDir } from '../helpers/audio'
import { createBackup, keepPlan, type BackupKind } from '../../src/main/backup/core'
import {
  applyPendingRestore,
  cancelPendingRestore,
  checkForRestore,
  confirmRestoreOpened,
  hasPendingRestore,
  LIBRARY_SCHEMA_VERSION,
  readRestoreResult,
  requestRestore,
  setPendingUndo
} from '../../src/main/backup/restore'

// The restore swap (backup/restore.ts) against real WAL-mode SQLite files.
// "Force quit" is simulated by copying the library's files while a
// connection still has writes in its -wal: the state a killed app leaves.

let root: string
let lib: string // the library folder (cratecloud)
let backupDir: string

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tracks (id INTEGER PRIMARY KEY, title TEXT, energy INTEGER);
  CREATE TABLE IF NOT EXISTS crates (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);
  CREATE TABLE IF NOT EXISTS consent_events (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, text_version INTEGER, at INTEGER);
  CREATE TABLE IF NOT EXISTS stats_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, anon_install_id TEXT, event_type TEXT,
    payload TEXT, track_id INTEGER REFERENCES tracks(id), crate_id INTEGER REFERENCES crates(id));
`

function open(path = join(lib, 'library.db')): Database.Database {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(SCHEMA)
  if (Number(db.pragma('user_version', { simple: true })) === 0) db.pragma('user_version = 2')
  return db
}

// Everything a DJ would notice, as plain data.
function dump(path = join(lib, 'library.db')): Record<string, unknown[]> {
  const db = new Database(path, { readonly: true })
  try {
    return {
      tracks: db.prepare('SELECT * FROM tracks ORDER BY id').all(),
      crates: db.prepare('SELECT * FROM crates ORDER BY id').all(),
      settings: db.prepare(`SELECT key, value FROM app_settings ORDER BY key`).all()
    }
  } finally {
    db.close()
  }
}

function local(path = join(lib, 'library.db')): Record<string, unknown[]> {
  const db = new Database(path, { readonly: true })
  try {
    return {
      consent: db.prepare('SELECT action, text_version FROM consent_events ORDER BY id').all(),
      queue: db.prepare('SELECT anon_install_id, track_id FROM stats_queue ORDER BY id').all(),
      ids: db
        .prepare(`SELECT key, value FROM app_settings WHERE key LIKE 'stats_%' ORDER BY key`)
        .all()
    }
  } finally {
    db.close()
  }
}

let backupPath: string
let backedUp: Record<string, unknown[]>
let current: Record<string, unknown[]>

test.beforeEach(async () => {
  root = makeTempDir('deepcrated-restore-')
  lib = join(root, 'cratecloud')
  backupDir = join(lib, 'backups')
  mkdirSync(lib, { recursive: true })

  const db = open()
  db.prepare('INSERT INTO tracks (title, energy) VALUES (?, ?), (?, ?)').run('Intro', 3, 'Peak', 9)
  db.prepare('INSERT INTO crates (name) VALUES (?)').run('Warmup')
  db.prepare(
    `INSERT INTO app_settings (key, value) VALUES ('stats_install_id', 'OLD-ID'), ('theme', 'dark')`
  ).run()
  const made = await createBackup({
    dir: backupDir,
    kind: 'manual',
    appVersion: 'test',
    copyTo: (dest) => db.backup(dest),
    sourceBytes: 1,
    freeBytes: () => 1e12
  })
  if (made.status !== 'created') throw new Error('setup backup failed')
  backupPath = made.backup.path
  backedUp = dump(backupPath)

  // Then the DJ keeps working: a bad bulk edit, a deleted crate, a new
  // track, and (separately, on this computer) turning stats on.
  db.prepare('UPDATE tracks SET energy = 1, title = upper(title)').run()
  db.prepare('DELETE FROM crates').run()
  db.prepare('INSERT INTO tracks (title, energy) VALUES (?, ?)').run('New', 5)
  db.prepare(`UPDATE app_settings SET value = 'NEW-ID' WHERE key = 'stats_install_id'`).run()
  db.prepare(`INSERT INTO consent_events (action, text_version, at) VALUES ('granted', 2, 1)`).run()
  db.prepare(
    `INSERT INTO stats_queue (anon_install_id, event_type, payload, track_id) VALUES ('NEW-ID', 'play', '{}', 3)`
  ).run()
  db.close() // a clean quit: the -wal is checkpointed
  current = dump()
})

test.afterEach(() => rmSync(root, { recursive: true, force: true }))

async function request(undo: string | null = 'undo-id'): Promise<void> {
  const r = await requestRestore(lib, backupPath, {
    backupCreatedAt: '2026-12-01T10:00:00Z',
    undoBackupId: undo
  })
  expect(r).toEqual({ ok: true })
}

test('restoring brings back exactly what was backed up', async () => {
  await request()
  expect(hasPendingRestore(lib)).toBe(true)
  expect(await applyPendingRestore(lib)).toBe('swapped')
  confirmRestoreOpened(lib)

  const restored = dump()
  // Everything but the computer's own stats bookkeeping is the backup's.
  expect(restored.tracks).toEqual(backedUp.tracks)
  expect(restored.crates).toEqual(backedUp.crates)
  expect(restored.settings.filter((r) => !(r as { key: string }).key.startsWith('stats_'))).toEqual(
    backedUp.settings.filter((r) => !(r as { key: string }).key.startsWith('stats_'))
  )
  expect(readRestoreResult(lib)).toMatchObject({ status: 'restored', undoBackupId: 'undo-id' })
  // Done: no request, no leftovers, and with an undo backup the replaced
  // library is not kept twice.
  expect(hasPendingRestore(lib)).toBe(false)
  expect(
    readdirSync(lib).filter((n) => n.startsWith('library-') || n.startsWith('restore-incoming'))
  ).toEqual([])
})

test("this computer's stats choice, install id and unsent queue survive a restore", async () => {
  await request()
  await applyPendingRestore(lib)
  confirmRestoreOpened(lib)
  expect(local()).toEqual({
    consent: [{ action: 'granted', text_version: 2 }],
    // Track 3 does not exist in the restored library: the link is dropped,
    // the queued event kept.
    queue: [{ anon_install_id: 'NEW-ID', track_id: null }],
    ids: [{ key: 'stats_install_id', value: 'NEW-ID' }]
  })
})

test('a restore from the startup error screen keeps the library it replaced', async () => {
  await request(null)
  await applyPendingRestore(lib)
  confirmRestoreOpened(lib)
  const result = readRestoreResult(lib)
  expect(result?.keptPreviousAs).toMatch(/^library-before-restore-.*\.db$/)
  expect(dump(join(lib, result!.keptPreviousAs!))).toEqual(current)
})

test('the undo backup id recorded after the request is the one reported', async () => {
  await request(null)
  setPendingUndo(lib, 'made-later')
  await applyPendingRestore(lib)
  confirmRestoreOpened(lib)
  expect(readRestoreResult(lib)?.undoBackupId).toBe('made-later')
})

test('refuses a damaged file, a file that is not a library, and a newer backup', async () => {
  const junk = join(root, 'junk.db')
  writeFileSync(junk, Buffer.alloc(8192, 9))
  const notOurs = join(root, 'notes.db')
  const n = new Database(notOurs)
  n.exec('CREATE TABLE notes (t TEXT)')
  n.close()
  const newer = join(root, 'newer.db')
  copyFileSync(backupPath, newer)
  const nd = new Database(newer)
  nd.pragma(`user_version = ${LIBRARY_SCHEMA_VERSION + 1}`)
  nd.close()

  for (const file of [junk, notOurs, newer]) {
    const r = await requestRestore(lib, file, { backupCreatedAt: null, undoBackupId: null })
    expect(r.ok).toBe(false)
  }
  expect(checkForRestore(newer)).toMatchObject({ ok: false, newer: true })
  expect(hasPendingRestore(lib)).toBe(false)
  expect(existsSync(join(lib, 'restore-incoming.db'))).toBe(false)
  expect(dump()).toEqual(current)
})

test('a copy changed after it was checked is refused and nothing changes', async () => {
  await request()
  const incoming = new Database(join(lib, 'restore-incoming.db'))
  incoming.prepare('UPDATE tracks SET energy = 0').run()
  incoming.close()
  expect(await applyPendingRestore(lib)).toBe('refused')
  expect(readRestoreResult(lib)).toMatchObject({ status: 'refused' })
  expect(dump()).toEqual(current)
  expect(hasPendingRestore(lib)).toBe(false)
})

test('a cancelled request leaves nothing behind', async () => {
  await request()
  cancelPendingRestore(lib)
  expect(hasPendingRestore(lib)).toBe(false)
  expect(existsSync(join(lib, 'restore-incoming.db'))).toBe(false)
  expect(await applyPendingRestore(lib)).toBe('none')
  expect(dump()).toEqual(current)
})

// ── Force quit at each step ──────────────────────────────────────────────
// The library has writes still in its -wal when the "quit" happens, which
// is what a killed app leaves and what a careless move would lose.

function leaveUncheckpointedWrite(): Record<string, unknown[]> {
  // Open, write, and snapshot the files without closing: a crash.
  const db = open()
  db.pragma('wal_autocheckpoint = 0')
  db.prepare('INSERT INTO tracks (title, energy) VALUES (?, ?)').run('Only in the wal', 7)
  const snap = join(root, 'snap')
  mkdirSync(snap)
  copyFileSync(join(lib, 'library.db'), join(snap, 'library.db'))
  copyFileSync(join(lib, 'library.db-wal'), join(snap, 'library.db-wal'))
  db.close()
  for (const n of ['library.db', 'library.db-wal', 'library.db-shm'])
    rmSync(join(lib, n), { force: true })
  copyFileSync(join(snap, 'library.db'), join(lib, 'library.db'))
  copyFileSync(join(snap, 'library.db-wal'), join(lib, 'library.db-wal'))
  expect(existsSync(join(lib, 'library.db-wal'))).toBe(true)
  return dump()
}

function expectWorkingLibrary(expected: Record<string, unknown[]>): void {
  const db = new Database(join(lib, 'library.db'))
  expect(db.pragma('quick_check', { simple: true })).toBe('ok')
  db.close()
  expect(dump()).toEqual(expected)
}

test('quit after the request, before the restart: the restore still happens', async () => {
  leaveUncheckpointedWrite()
  await request()
  expect(await applyPendingRestore(lib)).toBe('swapped')
  confirmRestoreOpened(lib)
  expect(dump().tracks).toEqual(backedUp.tracks)
})

test('quit after moving the -wal but not the library: nothing is lost either way', async () => {
  const before = leaveUncheckpointedWrite()
  await request()
  renameSync(join(lib, 'library.db-wal'), join(lib, 'library-previous.db-wal'))
  expect(await applyPendingRestore(lib)).toBe('swapped')
  // Now the restored library fails to open (simulated by never confirming):
  // the next start must give back the original, uncheckpointed write included.
  expect(await applyPendingRestore(lib)).toBe('rolled-back')
  expectWorkingLibrary(before)
})

test('quit after moving the library aside, before the backup is in place', async () => {
  leaveUncheckpointedWrite()
  await request()
  renameSync(join(lib, 'library.db-wal'), join(lib, 'library-previous.db-wal'))
  renameSync(join(lib, 'library.db'), join(lib, 'library-previous.db'))
  expect(existsSync(join(lib, 'library.db'))).toBe(false)
  expect(await applyPendingRestore(lib)).toBe('swapped')
  confirmRestoreOpened(lib)
  expect(dump().tracks).toEqual(backedUp.tracks)
})

test('quit after the backup is in place, before the swap was recorded', async () => {
  leaveUncheckpointedWrite()
  await request()
  renameSync(join(lib, 'library.db-wal'), join(lib, 'library-previous.db-wal'))
  renameSync(join(lib, 'library.db'), join(lib, 'library-previous.db'))
  renameSync(join(lib, 'restore-incoming.db'), join(lib, 'library.db'))
  expect(await applyPendingRestore(lib)).toBe('swapped')
  confirmRestoreOpened(lib)
  expect(dump().tracks).toEqual(backedUp.tracks)
  expect(local().ids).toEqual([{ key: 'stats_install_id', value: 'NEW-ID' }])
})

test('the restored library never opened: the next start puts the previous one back', async () => {
  const before = leaveUncheckpointedWrite()
  await request()
  expect(await applyPendingRestore(lib)).toBe('swapped')
  // No confirmRestoreOpened: the app died opening it.
  expect(await applyPendingRestore(lib)).toBe('rolled-back')
  expectWorkingLibrary(before)
  expect(readRestoreResult(lib)).toMatchObject({ status: 'rolled-back' })
  expect(hasPendingRestore(lib)).toBe(false)
  expect(await applyPendingRestore(lib)).toBe('none')
})

test('a damaged request file never swaps anything', async () => {
  await request()
  writeFileSync(join(lib, 'restore-pending.json'), '{broken')
  expect(await applyPendingRestore(lib)).toBe('rolled-back')
  expect(dump()).toEqual(current)
})

test('keeps the last 3 copies made before a restore', () => {
  const now = new Date('2026-12-14T12:00:00Z')
  const list = [1, 2, 3, 4, 5].map((d) => ({
    id: `pre${d}`,
    kind: 'pre-restore' as BackupKind,
    createdAt: new Date(now.getTime() - d * 3600_000).toISOString()
  }))
  const { keep } = keepPlan(list, now)
  expect([...keep].sort()).toEqual(['pre1', 'pre2', 'pre3'])
})
