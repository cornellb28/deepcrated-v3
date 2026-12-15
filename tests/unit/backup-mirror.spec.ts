import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../helpers/audio'
import { artworkHashesInBackups, createBackup, listBackups } from '../../src/main/backup/core'
import {
  checkLocation,
  mirrorArtworkDir,
  mirrorBackups,
  mirrorLibraryDir,
  readLocationState,
  restoreCovers,
  writeLocationState
} from '../../src/main/backup/mirror'

// The second backup location (backup/mirror.ts) against real files.

const HASH_A = 'a'.repeat(40)
const HASH_B = 'b'.repeat(40)

let root: string
let lib: string
let localBackups: string
let localArt: string
let drive: string
let live: Database.Database

function cover(dir: string, hash: string, body = hash): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${hash}.jpg`), `full ${body}`)
  writeFileSync(join(dir, `${hash}_200.jpg`), `thumb ${body}`)
}

async function backUp(now: Date, kind: 'daily' | 'manual' = 'manual'): Promise<string> {
  const made = await createBackup({
    dir: localBackups,
    kind,
    appVersion: 'test',
    copyTo: (dest) => live.backup(dest),
    sourceBytes: 1,
    freeBytes: () => 1e12,
    now
  })
  if (made.status !== 'created') throw new Error(`backup ${made.status}`)
  return made.backup.id
}

const roomy = { freeBytes: (): number => 1e12 }

test.beforeEach(() => {
  root = makeTempDir('deepcrated-mirror-')
  lib = join(root, 'cratecloud')
  localBackups = join(lib, 'backups')
  localArt = join(lib, 'artwork')
  drive = join(root, 'external')
  mkdirSync(lib, { recursive: true })
  mkdirSync(drive)
  live = new Database(join(lib, 'library.db'))
  live.pragma('journal_mode = WAL')
  live.exec(`
    CREATE TABLE tracks (id INTEGER PRIMARY KEY, title TEXT, artwork_hash TEXT);
    CREATE TABLE crates (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
  `)
  live
    .prepare('INSERT INTO tracks (title, artwork_hash) VALUES (?, ?), (?, ?), (?, NULL)')
    .run('A', HASH_A, 'B', HASH_B, 'No cover')
  cover(localArt, HASH_A)
  cover(localArt, HASH_B)
})

test.afterEach(() => {
  live.close()
  rmSync(root, { recursive: true, force: true })
})

test('choosing a folder: refuses missing, a file, and the data folder; flags the same drive', () => {
  expect(checkLocation(join(root, 'nope'), lib).ok).toBe(false)
  writeFileSync(join(root, 'file.txt'), 'x')
  expect(checkLocation(join(root, 'file.txt'), lib).ok).toBe(false)
  expect(checkLocation(localBackups, lib).ok).toBe(false)
  mkdirSync(localBackups, { recursive: true })
  expect(checkLocation(join(lib, 'backups'), lib).ok).toBe(false)
  expect(checkLocation(root, lib).ok).toBe(false) // contains the data folder
  // A temp folder is on the same disk as the temp library.
  expect(checkLocation(drive, lib)).toEqual({ ok: true, sameDrive: true })
})

test('an unplugged drive is reported, and its folder is never created', async () => {
  await backUp(new Date('2026-12-14T10:00:00Z'))
  const gone = join(root, 'Volumes', 'MUSIC')
  const result = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: gone,
    ...roomy
  })
  expect(result).toEqual({ status: 'unreachable' })
  expect(existsSync(gone)).toBe(false)
})

test('copies every backup and every cover once, then only what is new', async () => {
  const first = await backUp(new Date('2026-12-14T10:00:00Z'))
  const r1 = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  expect(r1).toMatchObject({ status: 'ok', copied: [first], coversCopied: 4, newestId: first })
  expect(listBackups(mirrorLibraryDir(drive)).map((b) => b.id)).toEqual([first])
  expect(readdirSync(mirrorArtworkDir(drive)).sort()).toEqual(
    [`${HASH_A}.jpg`, `${HASH_A}_200.jpg`, `${HASH_B}.jpg`, `${HASH_B}_200.jpg`].sort()
  )

  // Nothing new: nothing copied.
  const r2 = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  expect(r2).toMatchObject({ status: 'ok', copied: [], coversCopied: 0 })

  // A new cover and a new backup; one cover removed locally.
  const HASH_C = 'c'.repeat(40)
  cover(localArt, HASH_C)
  rmSync(join(localArt, `${HASH_A}.jpg`))
  live.prepare('UPDATE tracks SET artwork_hash = ? WHERE id = 1').run(HASH_C)
  const second = await backUp(new Date('2026-12-14T11:00:00Z'))
  const r3 = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  expect(r3).toMatchObject({ status: 'ok', copied: [second], coversCopied: 2 })
  // Covers there are never deleted: the first backup still needs HASH_A.
  expect(existsSync(join(mirrorArtworkDir(drive), `${HASH_A}.jpg`))).toBe(true)
  // The copies are the same bytes as the originals.
  for (const b of listBackups(localBackups)) {
    expect(readFileSync(join(mirrorLibraryDir(drive), `${b.id}.db`))).toEqual(readFileSync(b.path))
  }
})

test('the second location keeps the same number of backups as this computer', async () => {
  for (let d = 0; d < 20; d++) {
    live.prepare('UPDATE tracks SET title = ? WHERE id = 1').run(`v${d}`)
    const t = new Date('2026-11-01T12:00:00')
    t.setDate(t.getDate() + d)
    await backUp(t, 'daily')
  }
  await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    now: new Date('2026-11-20T13:00:00'),
    ...roomy
  })
  // 20 daily copies in: 7 daily + up to 4 weekly kept there.
  const there = listBackups(mirrorLibraryDir(drive))
  expect(there.length).toBeLessThanOrEqual(11)
  expect(there.length).toBeGreaterThanOrEqual(8)
})

test('a nearly full drive is skipped and nothing is written', async () => {
  await backUp(new Date('2026-12-14T10:00:00Z'))
  const result = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    freeBytes: () => 1000
  })
  expect(result.status).toBe('skipped-low-space')
  expect(listBackups(mirrorLibraryDir(drive))).toEqual([])
  expect(readdirSync(mirrorArtworkDir(drive))).toEqual([])
})

test('a copy that does not match its original is never listed there', async () => {
  const id = await backUp(new Date('2026-12-14T10:00:00Z'))
  // The local file changed after its checksum was recorded.
  writeFileSync(join(localBackups, `${id}.db`), Buffer.alloc(4096, 1))
  const result = await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  expect(result.status).toBe('failed')
  expect(listBackups(mirrorLibraryDir(drive))).toEqual([])
  expect(readdirSync(mirrorLibraryDir(drive))).toEqual([])
})

test('leftovers from a pulled drive are cleared on the next copy', async () => {
  await backUp(new Date('2026-12-14T10:00:00Z'))
  mkdirSync(mirrorLibraryDir(drive), { recursive: true })
  writeFileSync(join(mirrorLibraryDir(drive), 'half.db.partial'), 'x')
  await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  expect(readdirSync(mirrorLibraryDir(drive)).filter((n) => n.endsWith('.partial'))).toEqual([])
})

test('restoring from the second location brings the covers it names, without overwriting', async () => {
  const id = await backUp(new Date('2026-12-14T10:00:00Z'))
  await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  // A new computer: no covers, except one that happens to exist already.
  const newArt = join(root, 'new-computer', 'artwork')
  cover(newArt, HASH_B, 'already here')
  const result = await restoreCovers(join(mirrorLibraryDir(drive), `${id}.db`), newArt)
  expect(result).toEqual({ copied: 2, missing: 0 })
  expect(readFileSync(join(newArt, `${HASH_A}.jpg`), 'utf8')).toBe(`full ${HASH_A}`)
  expect(readFileSync(join(newArt, `${HASH_B}.jpg`), 'utf8')).toBe('full already here')
})

test('covers are not copied for a local backup, and odd hash values never become paths', async () => {
  const id = await backUp(new Date('2026-12-14T10:00:00Z'))
  const elsewhere = join(root, 'elsewhere')
  expect(await restoreCovers(join(localBackups, `${id}.db`), elsewhere)).toEqual({
    copied: 0,
    missing: 0
  })

  live.prepare('UPDATE tracks SET artwork_hash = ? WHERE id = 3').run('../../escape')
  const id2 = await backUp(new Date('2026-12-14T11:00:00Z'))
  await mirrorBackups({
    localBackupDir: localBackups,
    localArtworkDir: localArt,
    picked: drive,
    ...roomy
  })
  const result = await restoreCovers(join(mirrorLibraryDir(drive), `${id2}.db`), elsewhere)
  expect(result.copied).toBe(4)
  expect(readdirSync(root)).not.toContain('escape.jpg')
})

test('covers a backup names are known, for the unused-cover cleanup', async () => {
  await backUp(new Date('2026-12-14T10:00:00Z'))
  expect([...artworkHashesInBackups(localBackups)].sort()).toEqual([HASH_A, HASH_B])
})

test('the chosen folder is remembered beside the library, not in it', () => {
  expect(readLocationState(lib)).toMatchObject({ path: null, asked: false })
  writeLocationState(lib, { ...readLocationState(lib), path: drive, asked: true })
  expect(readLocationState(lib)).toMatchObject({ path: drive, asked: true })
  expect(existsSync(join(lib, 'backup-location.json'))).toBe(true)
})
