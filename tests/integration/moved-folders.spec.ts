import { test, expect } from '@playwright/test'
import { createHash } from 'crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../helpers/audio'
import { hasElectron } from '../helpers/paths'
import { createProbeSession, unwrap, type ProbeOp, type ProbeSession } from '../helpers/probe'

// Repointing a library folder to a new place: after a restore on another
// computer (backup step 4), and the existing folder rename. The real schema
// (db.ts), in a headless Electron.

test.skip(!hasElectron(), 'electron/esbuild not installed')

let probe: ProbeSession
test.beforeEach(() => {
  probe = createProbeSession()
})
test.afterEach(() => probe.cleanup())

async function run<T = unknown>(ops: ProbeOp[]): Promise<T[]> {
  return unwrap<T>(await probe.run(ops), ops)
}

interface Root {
  id: number
  name: string
  path: string
}
interface Folder {
  id: number
  root_folder_id: number
  relative_path: string
  path: string
}

async function addRoot(name: string, path: string): Promise<number> {
  await run([{ fn: 'addRoot', args: [name, path] }])
  const [roots] = await run<Root[]>([{ fn: 'getAllRoots' }])
  return roots.find((r) => r.path === path)!.id
}

async function addTrack(filepath: string): Promise<number> {
  const [r] = await run<{ lastInsertRowid: number }>([
    {
      fn: 'insertTrack',
      args: [{ filepath, filename: filepath.split('/').pop(), title: 't', artist: 'a' }]
    }
  ])
  return r.lastInsertRowid
}

async function pathOf(id: number): Promise<string> {
  const [t] = await run<{ filepath: string }>([{ fn: 'getTrackById', args: [id] }])
  return t.filepath
}

test('repointing a folder with an underscore leaves look-alike folders alone', async () => {
  const mine = await addRoot('My_Music', '/m/My_Music')
  await addRoot('MyXMusic', '/m/MyXMusic')
  const a = await addTrack('/m/My_Music/a.mp3')
  const b = await addTrack('/m/MyXMusic/b.mp3')
  await run([{ fn: 'repointRootPath', args: [mine, '/m/My_Music', '/n/My_Music', 'My_Music'] }])
  expect(await pathOf(a)).toBe('/n/My_Music/a.mp3')
  expect(await pathOf(b)).toBe('/m/MyXMusic/b.mp3')
})

test('repointing a folder leaves a folder differing only in case alone', async () => {
  const upper = await addRoot('House', '/m/House')
  await addRoot('house', '/m/house')
  const a = await addTrack('/m/House/a.mp3')
  const b = await addTrack('/m/house/b.mp3')
  await run([{ fn: 'repointRootPath', args: [upper, '/m/House', '/n/House', 'House'] }])
  expect(await pathOf(a)).toBe('/n/House/a.mp3')
  expect(await pathOf(b)).toBe('/m/house/b.mp3')
})

test('repointing handles names with percent signs and non-Latin characters', async () => {
  const root = await addRoot('100% Vinyl 🎵', '/m/100% Vinyl 🎵')
  await addRoot('100X Vinyl', '/m/100X Vinyl')
  const a = await addTrack('/m/100% Vinyl 🎵/Ünïcode/a.mp3')
  const b = await addTrack('/m/100X Vinyl/b.mp3')
  await run([
    { fn: 'repointRootPath', args: [root, '/m/100% Vinyl 🎵', '/Volumes/NEW/100% Vinyl 🎵', 'x'] }
  ])
  expect(await pathOf(a)).toBe('/Volumes/NEW/100% Vinyl 🎵/Ünïcode/a.mp3')
  expect(await pathOf(b)).toBe('/m/100X Vinyl/b.mp3')
})

test('renaming a subfolder does not touch same-named folders in another library folder', async () => {
  const a = await addRoot('A', '/a')
  const b = await addRoot('B', '/b')
  await run([
    { fn: 'ensureFolderTree', args: [a, ['Edits', 'Edits/Deep']] },
    { fn: 'ensureFolderTree', args: [b, ['Edits', 'Edits/Deep']] }
  ])
  const [treeA] = await run<Folder[]>([{ fn: 'getFolderTree', args: [a] }])
  const editsA = treeA.find((f) => f.relative_path === 'Edits')!
  await run([{ fn: 'repointFolderSubtree', args: [editsA.id, '/a/Edits', '/a/Edits2', 'Edits2'] }])

  const [afterA, afterB] = await run<Folder[]>([
    { fn: 'getFolderTree', args: [a] },
    { fn: 'getFolderTree', args: [b] }
  ])
  expect(afterA.map((f) => f.relative_path).sort()).toEqual(['', 'Edits2', 'Edits2/Deep'])
  expect(afterB.map((f) => f.relative_path).sort()).toEqual(['', 'Edits', 'Edits/Deep'])
})

// ── Pointing a library folder at its new place ───────────────────────────

function fingerprint(path: string): { sha: string; mtimeMs: number } {
  return {
    sha: createHash('sha256').update(readFileSync(path)).digest('hex'),
    mtimeMs: statSync(path).mtimeMs
  }
}

interface Plan {
  ok: boolean
  error?: string
  tracks?: number
  checked?: number
  found?: number
}

test.describe('a library folder that moved', () => {
  let disk: string
  let oldRoot: string
  let newRoot: string
  let rootId: number
  let ids: number[]

  test.beforeEach(async () => {
    disk = makeTempDir('deepcrated-moved-')
    // An underscore on purpose: the old LIKE matching treated it as a wildcard.
    oldRoot = join(disk, 'old computer', 'DJ_Music')
    newRoot = join(disk, 'Volumes', 'NEW DRIVE', 'DJ_Music')
    mkdirSync(join(oldRoot, 'House'), { recursive: true })
    writeFileSync(join(oldRoot, 'a.mp3'), Buffer.alloc(2048, 1))
    writeFileSync(join(oldRoot, 'House', 'b.mp3'), Buffer.alloc(2048, 2))

    rootId = await addRoot('DJ_Music', oldRoot)
    await run([{ fn: 'ensureFolderTree', args: [rootId, ['', 'House']] }])
    ids = [await addTrack(join(oldRoot, 'a.mp3')), await addTrack(join(oldRoot, 'House', 'b.mp3'))]
    await run([
      { fn: 'updateTrackMeta', args: [{ id: ids[0], energy: 9 }] },
      { fn: 'insertCrate', args: ['Peak', null] },
      { fn: 'addTracksToCrate', args: [1, ids] }
    ])

    // The new computer: the folder is somewhere else, and the tracks look missing.
    mkdirSync(join(disk, 'Volumes', 'NEW DRIVE'), { recursive: true })
    renameSync(oldRoot, newRoot)
    await run([
      { fn: 'markTrackMissing', args: [join(oldRoot, 'a.mp3')] },
      { fn: 'markTrackMissing', args: [join(oldRoot, 'House', 'b.mp3')] }
    ])
  })
  test.afterEach(() => rmSync(disk, { recursive: true, force: true }))

  test('is listed as missing, and pointing it at the new place brings everything back', async () => {
    const before = fingerprint(join(newRoot, 'a.mp3'))
    const [missing] = await run<{ id: number; tracks: number }[]>([{ fn: 'listMissingRoots' }])
    expect(missing).toEqual([expect.objectContaining({ id: rootId, tracks: 2 })])

    const [plan] = await run<Plan>([{ fn: 'planRelocate', args: [rootId, newRoot] }])
    expect(plan).toMatchObject({ ok: true, tracks: 2, checked: 2, found: 2 })

    const [result] = await run<{ ok: boolean; tracksUpdated: number; found: number }>([
      { fn: 'relocateRoot', args: [rootId, newRoot] }
    ])
    expect(result).toEqual({ ok: true, tracksUpdated: 2, found: 2 })

    const [a, b, crate, roots, tree, stillMissing] = await run<unknown>([
      { fn: 'getTrackById', args: [ids[0]] },
      { fn: 'getTrackById', args: [ids[1]] },
      { fn: 'getCrateTracks', args: [1] },
      { fn: 'getAllRoots' },
      { fn: 'getFolderTree', args: [rootId] },
      { fn: 'listMissingRoots' }
    ])
    // Same tracks (same ids, rating, crate), new paths, no longer missing.
    expect(a).toMatchObject({ filepath: join(newRoot, 'a.mp3'), energy: 9, missing: 0 })
    expect(b).toMatchObject({ filepath: join(newRoot, 'House', 'b.mp3'), missing: 0 })
    expect((crate as { id: number }[]).map((t) => t.id).sort()).toEqual([...ids].sort())
    expect((roots as Root[]).find((r) => r.id === rootId)).toMatchObject({ path: newRoot })
    expect((tree as Folder[]).map((f) => f.path).sort()).toEqual([newRoot, join(newRoot, 'House')])
    expect(stillMissing).toEqual([])
    // Only the library changed: the music file is byte-for-byte the same.
    expect(fingerprint(join(newRoot, 'a.mp3'))).toEqual(before)
  })

  test('a wrong folder is reported before anything changes', async () => {
    const wrong = join(disk, 'Volumes', 'NEW DRIVE')
    mkdirSync(join(wrong, 'Other'), { recursive: true })
    const [plan] = await run<Plan>([{ fn: 'planRelocate', args: [rootId, join(wrong, 'Other')] }])
    expect(plan).toMatchObject({ ok: true, found: 0, checked: 2 })
    const [a] = await run<{ filepath: string }>([{ fn: 'getTrackById', args: [ids[0]] }])
    expect(a.filepath).toBe(join(oldRoot, 'a.mp3'))
  })

  test('refuses a file, a folder overlapping another library folder, and tracks already imported there', async () => {
    const [notFolder] = await run<Plan>([
      { fn: 'planRelocate', args: [rootId, join(newRoot, 'a.mp3')] }
    ])
    expect(notFolder.ok).toBe(false)

    const otherRoot = join(disk, 'Volumes', 'NEW DRIVE', 'Crates')
    mkdirSync(otherRoot)
    await addRoot('Crates', otherRoot)
    const [overlap] = await run<Plan>([
      { fn: 'planRelocate', args: [rootId, join(disk, 'Volumes', 'NEW DRIVE')] }
    ])
    expect(overlap).toMatchObject({ ok: false })
    expect(overlap.error).toContain('Crates')

    // The DJ already imported the folder at its new place on this computer.
    await addTrack(join(newRoot, 'a.mp3'))
    const [conflict] = await run<Plan>([{ fn: 'planRelocate', args: [rootId, newRoot] }])
    expect(conflict.ok).toBe(false)
    expect(conflict.error).toContain('1 of these tracks')
    const [r] = await run<{ ok: boolean }>([{ fn: 'relocateRoot', args: [rootId, newRoot] }])
    expect(r.ok).toBe(false)
    const [a] = await run<{ filepath: string }>([{ fn: 'getTrackById', args: [ids[0]] }])
    expect(a.filepath).toBe(join(oldRoot, 'a.mp3'))
  })

  test('a name the DJ chose is kept; a plain folder name follows the new folder', async () => {
    const renamed = join(disk, 'Volumes', 'NEW DRIVE', 'Music 2026')
    renameSync(newRoot, renamed)
    await run([{ fn: 'relocateRoot', args: [rootId, renamed] }])
    const [roots] = await run<Root[]>([{ fn: 'getAllRoots' }])
    expect(roots.find((r) => r.id === rootId)?.name).toBe('Music 2026')
  })
})
