import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { hasElectron } from '../helpers/paths'
import { makeTempDir } from '../helpers/audio'
import { createProbeSession, unwrap, type ProbeOp, type ProbeSession } from '../helpers/probe'

// Back up now and the backup status, through the real runtime against the
// real library schema (db.ts), in a headless Electron.

test.skip(!hasElectron(), 'electron/esbuild not installed')

let probe: ProbeSession
let music: string
test.beforeEach(() => {
  probe = createProbeSession()
  music = makeTempDir('deepcrated-backup-music-')
})
test.afterEach(() => {
  probe.cleanup()
  rmSync(music, { recursive: true, force: true })
})

async function run<T = unknown>(ops: ProbeOp[]): Promise<T[]> {
  return unwrap<T>(await probe.run(ops), ops)
}

interface Status {
  autoEnabled: boolean
  folder: string
  backups: { id: string; kind: string; tracks: number; crates: number; schemaVersion: number }[]
  lastOutcome: { status: string } | null
}

function fingerprint(path: string): { sha: string; mtimeMs: number } {
  return {
    sha: createHash('sha256').update(readFileSync(path)).digest('hex'),
    mtimeMs: statSync(path).mtimeMs
  }
}

test('Back up now copies the library, with its tags, crates and energy, and no music file changes', async () => {
  const songPath = join(music, 'song.mp3')
  writeFileSync(songPath, Buffer.alloc(4096, 3))
  const before = fingerprint(songPath)

  const [a] = await run<{ lastInsertRowid: number }>([
    {
      fn: 'insertTrack',
      args: [{ filepath: songPath, filename: 'song.mp3', title: 'Song', artist: 'A' }]
    }
  ])
  const id = a.lastInsertRowid
  await run([
    { fn: 'updateTrackMeta', args: [{ id, energy: 8 }] },
    { fn: 'insertCrate', args: ['Peak time', null] },
    { fn: 'addTracksToCrate', args: [1, [id]] }
  ])
  const [tagId] = await run<number>([{ fn: 'findOrCreateTag', args: ['mood', 'Dark'] }])
  await run([{ fn: 'applyTag', args: [id, tagId] }])

  const [outcome, status] = await run<{ status: string }>([
    { fn: 'backUp', args: ['manual'] },
    { fn: 'getBackupStatus' }
  ])
  expect(outcome.status).toBe('created')
  const s = status as unknown as Status
  expect(s.autoEnabled).toBe(true)
  expect(s.folder).toBe(join(probe.userDataDir, 'cratecloud', 'backups'))
  expect(s.backups).toHaveLength(1)
  expect(s.backups[0]).toMatchObject({ kind: 'manual', tracks: 1, crates: 1, schemaVersion: 2 })

  const path = join(s.folder, `${s.backups[0].id}.db`)
  const [check] = await run<{ ok: boolean }>([{ fn: 'checkBackupFile', args: [path] }])
  expect(check.ok).toBe(true)

  const copy = new Database(path, { readonly: true })
  try {
    expect(copy.prepare('SELECT energy, title FROM tracks WHERE id = ?').get(id)).toEqual({
      energy: 8,
      title: 'Song'
    })
    expect(copy.prepare('SELECT name FROM crates').all()).toEqual([{ name: 'Peak time' }])
    expect(
      copy
        .prepare(
          `SELECT t.value FROM track_tags tt JOIN tags t ON t.id = tt.tag_id WHERE tt.track_id = ?`
        )
        .all(id)
    ).toEqual([{ value: 'Dark' }])
  } finally {
    copy.close()
  }

  // Backups never read or write a music file.
  expect(fingerprint(songPath)).toEqual(before)
})

test('a daily copy of an unchanged library is skipped; switching daily copies off is remembered', async () => {
  // In one session, as the schedule runs. (Across launches the copy differs
  // anyway: db.ts's startup seeding advances AUTOINCREMENT counters, so the
  // first daily check after a launch always makes a copy.)
  const [first, second] = await run<{ status: string }>([
    { fn: 'backUp', args: ['daily'] },
    { fn: 'backUp', args: ['daily'] }
  ])
  expect(first.status).toBe('created')
  expect(second.status).toBe('unchanged')

  await run([{ fn: 'setAutoBackupEnabled', args: [false] }])
  const [status] = await run<Status>([{ fn: 'getBackupStatus' }])
  expect(status.autoEnabled).toBe(false)
  expect(status.backups).toHaveLength(1)
})

test('restore brings the library back after a restart, and undo puts it back again', async () => {
  const songPath = join(music, 'song.mp3')
  writeFileSync(songPath, Buffer.alloc(4096, 5))
  const before = fingerprint(songPath)

  const [a] = await run<{ lastInsertRowid: number }>([
    {
      fn: 'insertTrack',
      args: [{ filepath: songPath, filename: 'song.mp3', title: 'Song', artist: 'A' }]
    }
  ])
  const id = a.lastInsertRowid
  await run([
    { fn: 'updateTrackMeta', args: [{ id, energy: 8, title: 'Song' }] },
    { fn: 'insertCrate', args: ['Peak time', null] },
    { fn: 'addTracksToCrate', args: [1, [id]] }
  ])
  const [made] = await run<{ status: string; id: string }>([{ fn: 'backUp', args: ['manual'] }])
  expect(made.status).toBe('created')

  // The mistake: a bad edit and a deleted crate.
  await run([
    { fn: 'updateTrackMeta', args: [{ id, energy: 1, title: 'WRONG' }] },
    { fn: 'deleteCrate', args: [1] }
  ])

  const [prepared] = await run<{ ok: boolean }>([{ fn: 'prepareRestore', args: [made.id] }])
  expect(prepared.ok).toBe(true)

  // The next start swaps it in (the probe does what boot.ts does).
  const [restored, crates, status] = await run<unknown>([
    { fn: 'getTrackById', args: [id] },
    { fn: 'getAllCrates' },
    { fn: 'getBackupStatus' }
  ])
  expect(restored).toMatchObject({ energy: 8, title: 'Song' })
  expect((crates as { name: string }[]).map((c) => c.name)).toEqual(['Peak time'])
  const s = status as Status & {
    lastRestore: { status: string; undoBackupId: string } | null
    backups: { id: string; kind: string }[]
  }
  expect(s.lastRestore).toMatchObject({ status: 'restored' })
  const undo = s.backups.find((b) => b.id === s.lastRestore!.undoBackupId)
  expect(undo?.kind).toBe('pre-restore')

  // Undo: restore the copy saved just before.
  await run([{ fn: 'prepareRestore', args: [undo!.id] }])
  const [undone, undoneCrates] = await run<unknown>([
    { fn: 'getTrackById', args: [id] },
    { fn: 'getAllCrates' }
  ])
  expect(undone).toMatchObject({ energy: 1, title: 'WRONG' })
  expect(undoneCrates).toEqual([])

  // Neither restore touched the music file.
  expect(fingerprint(songPath)).toEqual(before)
})

test('a lost computer: a new install restores from the second location, covers included', async () => {
  const drive = makeTempDir('deepcrated-backup-drive-')
  const hash = 'c'.repeat(40)
  const other = createProbeSession()
  try {
    // Computer A: a library with a cover, backing up to the drive.
    const [a] = await run<{ lastInsertRowid: number }>([
      {
        fn: 'insertTrack',
        args: [
          { filepath: join(music, 'a.mp3'), filename: 'a.mp3', title: 'With cover', artist: 'A' }
        ]
      }
    ])
    await run([
      { fn: 'setTrackArtworkHash', args: [a.lastInsertRowid, hash] },
      { fn: 'updateTrackMeta', args: [{ id: a.lastInsertRowid, energy: 6 }] },
      { fn: 'insertCrate', args: ['Sunday', null] },
      { fn: 'setBackupLocation', args: [drive] }
    ])
    const artA = join(probe.userDataDir, 'cratecloud', 'artwork')
    mkdirSync(artA, { recursive: true })
    writeFileSync(join(artA, `${hash}.jpg`), 'cover bytes')
    writeFileSync(join(artA, `${hash}_200.jpg`), 'thumb bytes')
    const [made] = await run<{ status: string; id: string }>([
      { fn: 'backUp', args: ['manual'] },
      { fn: 'copyToSecondLocation' }
    ])
    expect(made.status).toBe('created')
    const [stateA] = await run<{ lastCopiedId: string; lastError: string | null }>([
      { fn: 'readBackupLocation' }
    ])
    expect(stateA).toMatchObject({ lastCopiedId: made.id, lastError: null })

    // Computer B: a fresh install. The DJ picks the backup on the drive.
    const onDrive = join(drive, 'DeepCrated Backups', 'library', `${made.id}.db`)
    const runB = async <T = unknown>(ops: ProbeOp[]): Promise<T[]> =>
      unwrap<T>(await other.run(ops), ops)
    const [preview] = await runB<{ ok: boolean; ref: string; tracks: number; crates: number }>([
      { fn: 'previewPickedFile', args: [onDrive] }
    ])
    expect(preview).toMatchObject({ ok: true, tracks: 1, crates: 1 })
    // Pick and restore in one process: the picked file's token lives there.
    const [prepared] = await runB<{ ok: boolean }>([{ fn: 'restorePickedFile', args: [onDrive] }])
    expect(prepared).toEqual({ ok: true })

    const [track, crates, location] = await runB<unknown>([
      { fn: 'getTrackById', args: [a.lastInsertRowid] },
      { fn: 'getAllCrates' },
      { fn: 'readBackupLocation' }
    ])
    expect(track).toMatchObject({ title: 'With cover', energy: 6, artwork_hash: hash })
    expect((crates as { name: string }[]).map((c) => c.name)).toEqual(['Sunday'])
    const artB = join(other.userDataDir, 'cratecloud', 'artwork')
    expect(readFileSync(join(artB, `${hash}.jpg`), 'utf8')).toBe('cover bytes')
    expect(readFileSync(join(artB, `${hash}_200.jpg`), 'utf8')).toBe('thumb bytes')
    // Computer B's own settings for the second location are its own.
    expect((location as { path: string | null }).path).toBeNull()
  } finally {
    other.cleanup()
    rmSync(drive, { recursive: true, force: true })
  }
})
