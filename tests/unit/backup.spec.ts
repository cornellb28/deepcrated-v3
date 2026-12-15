import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../helpers/audio'
import {
  checkBackupFile,
  createBackup,
  isDailyDue,
  keepPlan,
  listBackups,
  pruneBackups,
  type BackupKind,
  type CreateBackupOptions
} from '../../src/main/backup/core'

// Local backups, against a real SQLite file in WAL mode like the library.
// The real library schema is exercised by tests/integration/backup.spec.ts.

let work: string
let backups: string
let live: Database.Database

function openLibrary(path: string): Database.Database {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracks (id INTEGER PRIMARY KEY, title TEXT, energy INTEGER);
    CREATE TABLE IF NOT EXISTS crates (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);
  `)
  db.pragma('user_version = 2')
  return db
}

test.beforeEach(() => {
  work = makeTempDir('deepcrated-backup-')
  backups = join(work, 'backups')
  live = openLibrary(join(work, 'library.db'))
  const add = live.prepare('INSERT INTO tracks (title, energy) VALUES (?, ?)')
  for (let i = 0; i < 50; i++) add.run(`Track ${i}`, i % 10)
  live.prepare('INSERT INTO crates (name) VALUES (?)').run('Warmup')
})

test.afterEach(() => {
  live.close()
  rmSync(work, { recursive: true, force: true })
})

function options(over: Partial<CreateBackupOptions> = {}): CreateBackupOptions {
  return {
    dir: backups,
    kind: 'daily' as BackupKind,
    appVersion: '1.2.3',
    copyTo: (dest) => live.backup(dest),
    sourceBytes: 1024,
    freeBytes: () => 100 * 1024 * 1024 * 1024,
    ...over
  }
}

test('a backup is a checked, standalone copy with its details beside it', async () => {
  const now = new Date('2026-12-14T20:31:05.123Z')
  const result = await createBackup(options({ now }))
  expect(result.status).toBe('created')
  if (result.status !== 'created') return
  const b = result.backup
  expect(b).toMatchObject({
    kind: 'daily',
    appVersion: '1.2.3',
    schemaVersion: 2,
    tracks: 50,
    crates: 1,
    createdAt: now.toISOString(),
    id: 'library-2026-12-14T20-31-05-123Z-daily'
  })
  expect(b.sha256).toMatch(/^[0-9a-f]{64}$/)

  // One .db and one .json, nothing else: no -wal/-shm, no leftover .partial.
  expect(readdirSync(backups).sort()).toEqual([`${b.id}.db`, `${b.id}.json`])
  expect(checkBackupFile(b.path)).toMatchObject({
    ok: true,
    tracks: 50,
    crates: 1,
    schemaVersion: 2
  })

  // The copy holds the data, not just the shape.
  const copy = new Database(b.path, { readonly: true })
  expect(copy.prepare('SELECT energy FROM tracks WHERE title = ?').get('Track 7')).toEqual({
    energy: 7
  })
  copy.close()

  expect(listBackups(backups).map((x) => x.id)).toEqual([b.id])
})

test('an unchanged library makes no new daily copy; a change does', async () => {
  const first = await createBackup(options({ now: new Date('2026-12-14T09:00:00Z') }))
  expect(first.status).toBe('created')

  const same = await createBackup(
    options({ now: new Date('2026-12-15T09:00:00Z'), skipIfUnchanged: true })
  )
  expect(same.status).toBe('unchanged')
  expect(listBackups(backups)).toHaveLength(1)

  live.prepare('UPDATE tracks SET energy = 9 WHERE id = 1').run()
  const changed = await createBackup(
    options({ now: new Date('2026-12-15T09:30:00Z'), skipIfUnchanged: true })
  )
  expect(changed.status).toBe('created')
  expect(listBackups(backups)).toHaveLength(2)
})

test('Back up now always makes a copy, even when nothing changed', async () => {
  await createBackup(options({ now: new Date('2026-12-14T09:00:00Z') }))
  const manual = await createBackup(
    options({ kind: 'manual', now: new Date('2026-12-14T09:05:00Z') })
  )
  expect(manual.status).toBe('created')
  expect(listBackups(backups).map((b) => b.kind)).toEqual(['manual', 'daily'])
})

test('low disk space skips the backup and writes nothing', async () => {
  const result = await createBackup(
    options({ sourceBytes: 10 * 1024 * 1024, freeBytes: () => 200 * 1024 * 1024 })
  )
  expect(result).toMatchObject({ status: 'skipped-low-space', freeBytes: 200 * 1024 * 1024 })
  expect(existsSync(backups) ? readdirSync(backups) : []).toEqual([])
})

test('a copy that fails its check is thrown away, never listed', async () => {
  const garbage = await createBackup(
    options({ copyTo: async (dest) => writeFileSync(dest, Buffer.alloc(8192, 7)) })
  )
  expect(garbage.status).toBe('failed')

  const notOurs = await createBackup(
    options({
      copyTo: async (dest) => {
        const other = new Database(dest)
        other.exec('CREATE TABLE notes (body TEXT)')
        other.close()
      }
    })
  )
  expect(notOurs).toMatchObject({
    status: 'failed',
    error: 'This file is not a DeepCrated library.'
  })

  const throws = await createBackup(
    options({
      copyTo: async () => {
        throw new Error('disk went away')
      }
    })
  )
  expect(throws).toMatchObject({ status: 'failed', error: 'disk went away' })

  expect(readdirSync(backups)).toEqual([])
})

test('leftovers from an interrupted backup are cleared on the next run', async () => {
  await createBackup(options({ now: new Date('2026-12-14T09:00:00Z') }))
  writeFileSync(join(backups, 'library-x-daily.db.partial'), 'half a copy')
  await createBackup(options({ kind: 'manual', now: new Date('2026-12-14T10:00:00Z') }))
  expect(readdirSync(backups).filter((n) => n.endsWith('.partial'))).toEqual([])
})

test('the list ignores anything that is not a complete backup', async () => {
  const made = await createBackup(options())
  if (made.status !== 'created') throw new Error('setup failed')
  // Unparseable details, details for a missing copy, and details pointing
  // outside the folder.
  writeFileSync(join(backups, 'broken.json'), '{not json')
  writeFileSync(
    join(backups, 'library-gone-daily.json'),
    JSON.stringify({ ...made.backup, file: 'library-gone-daily.db' })
  )
  writeFileSync(
    join(backups, 'library-escape-daily.json'),
    JSON.stringify({ ...made.backup, file: '../library.db' })
  )
  expect(listBackups(backups).map((b) => b.id)).toEqual([made.backup.id])
})

test('a backup taken while the library is being written to is a valid copy', async () => {
  const add = live.prepare('INSERT INTO tracks (title, energy) VALUES (?, ?)')
  const big = live.transaction((n: number) => {
    for (let i = 0; i < n; i++) add.run(`Bulk ${i} ${'x'.repeat(200)}`, 5)
  })
  big(20000)

  let writing = true
  let written = 0
  const writer = (async () => {
    while (writing) {
      add.run(`During ${written++}`, 3)
      await new Promise((r) => setImmediate(r))
    }
  })()
  const result = await createBackup(
    options({ copyTo: (dest) => live.backup(dest, { progress: () => 10 }) })
  )
  writing = false
  await writer

  expect(result.status).toBe('created')
  if (result.status !== 'created') return
  expect(written).toBeGreaterThan(0)
  const check = checkBackupFile(result.backup.path)
  expect(check.ok).toBe(true)
  expect(check.tracks).toBeGreaterThanOrEqual(20050)
})

test('checking refuses a damaged file and a file that is not a library', () => {
  const junk = join(work, 'junk.db')
  writeFileSync(junk, Buffer.alloc(4096, 1))
  expect(checkBackupFile(junk).ok).toBe(false)
  expect(checkBackupFile(join(work, 'missing.db')).ok).toBe(false)
})

// ── Keeping ──────────────────────────────────────────────────────────────

const day = (iso: string): Date => new Date(`${iso}T12:00:00`) // local noon

test('keeps the newest copy per day for 7 days, then one per week for 4 weeks', () => {
  // Two copies a day for 60 days.
  const all: { id: string; kind: BackupKind; createdAt: string }[] = []
  for (let i = 0; i < 60; i++) {
    for (const hour of [9, 18]) {
      const t = day('2026-12-14')
      t.setDate(t.getDate() - i)
      t.setHours(hour)
      all.push({ id: `d${i}-${hour}`, kind: 'daily', createdAt: t.toISOString() })
    }
  }
  all.push({ id: 'manual-old', kind: 'manual', createdAt: day('2026-09-01').toISOString() })

  const { keep } = keepPlan(all, day('2026-12-14'))
  const dailies = [...keep].filter((id) => id.startsWith('d'))
  // Last 7 days: the evening copy of each.
  for (let i = 0; i < 7; i++) expect(keep.has(`d${i}-18`)).toBe(true)
  expect(keep.has('d0-9')).toBe(false)
  // Then exactly 4 weekly copies, all older than a week and within ~5 weeks.
  const weekly = dailies.filter((id) => Number(id.slice(1).split('-')[0]) >= 7)
  expect(weekly).toHaveLength(4)
  for (const id of weekly) expect(Number(id.slice(1).split('-')[0])).toBeLessThan(7 + 5 * 7)
  // Manual copies are never pruned.
  expect(keep.has('manual-old')).toBe(true)
})

test('weekly copies age through their slots when pruned day after day', async () => {
  // Simulates 70 days of one daily copy each, pruning after each one, the
  // way the app runs. A rule that kept the youngest copy per sliding week
  // would never let a copy grow older than two weeks.
  const ids: { id: string; kind: BackupKind; createdAt: string }[] = []
  let kept = new Set<string>()
  const start = day('2026-10-01')
  for (let i = 0; i < 70; i++) {
    const t = new Date(start)
    t.setDate(t.getDate() + i)
    ids.push({ id: `n${i}`, kind: 'daily', createdAt: t.toISOString() })
    const plan = keepPlan(
      ids.filter((b) => kept.has(b.id) || b.id === `n${i}`),
      t
    )
    kept = plan.keep
  }
  expect(kept.size).toBe(11)
  const ages = [...kept].map((id) => 69 - Number(id.slice(1)))
  expect(Math.max(...ages)).toBeGreaterThanOrEqual(21)
})

test('the newest backup is never pruned, however old', () => {
  const old = [
    { id: 'only', kind: 'daily' as BackupKind, createdAt: day('2025-01-01').toISOString() }
  ]
  expect(keepPlan(old, day('2026-12-14')).keep.has('only')).toBe(true)
})

test('pruning deletes both files of a removed backup and nothing else', async () => {
  const times = [day('2026-10-01'), day('2026-10-01'), day('2026-12-14')]
  times[0].setHours(9)
  for (const [i, t] of times.entries()) {
    live.prepare('UPDATE tracks SET energy = ? WHERE id = 1').run(i)
    await createBackup(options({ now: t }))
  }
  writeFileSync(join(backups, 'notes.txt'), 'mine')
  const removed = pruneBackups(backups, day('2026-12-14'))
  // Two copies on Oct 1: that week keeps only its newest.
  expect(removed).toHaveLength(1)
  expect(listBackups(backups)).toHaveLength(2)
  expect(readdirSync(backups)).toContain('notes.txt')
  expect(readdirSync(backups).filter((n) => n.includes(removed[0]))).toEqual([])
})

test('a daily copy is due once per calendar day', () => {
  expect(isDailyDue(null, day('2026-12-14'))).toBe(true)
  const morning = new Date(day('2026-12-14'))
  morning.setHours(9)
  const evening = new Date(day('2026-12-14'))
  evening.setHours(22)
  const nextMorning = new Date(day('2026-12-15'))
  nextMorning.setHours(8)
  expect(isDailyDue(morning, evening)).toBe(false)
  expect(isDailyDue(evening, nextMorning)).toBe(true)
})
