// ── Second backup location ───────────────────────────────────────────────
// Copies of the local backups, plus cover art, in a folder the DJ picks: an
// external drive, iCloud Drive, a NAS. This is what covers a lost or failed
// computer; the local copies beside the library do not.
//
// Layout inside the picked folder:
//   DeepCrated Backups/library/<id>.db + <id>.json   the same pairs as local
//   DeepCrated Backups/artwork/<hash>.jpg, <hash>_200.jpg
//
// Backups there are pruned by the same keep rules as local ones. Cover art
// there is only ever added to, never deleted: an older backup may still
// name a cover the library no longer uses, and restoring that backup on a
// new computer needs it.
//
// Free of electron and db.ts, like core.ts, so tests can drive it.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'
import Database from 'better-sqlite3'
import { copyFile, rename } from 'fs/promises'
import {
  DEFAULT_RESERVE_BYTES,
  freeBytesAt,
  listBackups,
  pruneBackups,
  sha256File,
  type BackupEntry
} from './core'

export const MIRROR_FOLDER = 'DeepCrated Backups'

export function mirrorLibraryDir(picked: string): string {
  return join(picked, MIRROR_FOLDER, 'library')
}

export function mirrorArtworkDir(picked: string): string {
  return join(picked, MIRROR_FOLDER, 'artwork')
}

// ── The chosen folder (kept outside the library) ─────────────────────────
// A file beside the library rather than a library setting: the folder
// belongs to this computer, and restoring a backup (perhaps made on another
// computer) must not change or point it somewhere that does not exist.

export interface LocationState {
  path: string | null
  // Asked once after the first import; never again after that.
  asked: boolean
  lastCopyAt: string | null
  lastCopiedId: string | null
  lastError: string | null
  lastErrorAt: string | null
}

const STATE_FILE = 'backup-location.json'

const EMPTY: LocationState = {
  path: null,
  asked: false,
  lastCopyAt: null,
  lastCopiedId: null,
  lastError: null,
  lastErrorAt: null
}

export function readLocationState(libraryDir: string): LocationState {
  try {
    const parsed = JSON.parse(readFileSync(join(libraryDir, STATE_FILE), 'utf8'))
    return { ...EMPTY, ...parsed }
  } catch {
    return { ...EMPTY }
  }
}

export function writeLocationState(libraryDir: string, state: LocationState): void {
  const path = join(libraryDir, STATE_FILE)
  writeFileSync(`${path}.partial`, JSON.stringify(state, null, 2))
  renameSync(`${path}.partial`, path)
}

// ── Choosing a folder ────────────────────────────────────────────────────

export interface LocationCheck {
  ok: boolean
  error?: string
  // On the same drive as the library: allowed, but it will not survive
  // that drive failing, and Settings says so.
  sameDrive?: boolean
}

function isInside(child: string, parent: string): boolean {
  const c = resolve(child)
  const p = resolve(parent)
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}

export function checkLocation(picked: string, libraryDir: string): LocationCheck {
  if (!existsSync(picked)) return { ok: false, error: 'That folder could not be found.' }
  if (!statSync(picked).isDirectory()) return { ok: false, error: 'Choose a folder, not a file.' }
  if (isInside(picked, libraryDir) || isInside(libraryDir, picked)) {
    return {
      ok: false,
      error: "Choose a folder outside DeepCrated's own data folder."
    }
  }
  try {
    mkdirSync(mirrorLibraryDir(picked), { recursive: true })
    const probe = join(mirrorLibraryDir(picked), '.write-test')
    writeFileSync(probe, 'ok')
    rmSync(probe, { force: true })
  } catch {
    return { ok: false, error: 'DeepCrated cannot write to that folder.' }
  }
  return { ok: true, sameDrive: statSync(picked).dev === statSync(libraryDir).dev }
}

// ── Copying ──────────────────────────────────────────────────────────────

export interface MirrorOptions {
  localBackupDir: string
  localArtworkDir: string
  picked: string
  now?: Date
  reserveBytes?: number
  freeBytes?: (dir: string) => number
}

export type MirrorResult =
  | { status: 'ok'; copied: string[]; coversCopied: number; newestId: string | null }
  | { status: 'unreachable' }
  | { status: 'skipped-low-space'; freeBytes: number; neededBytes: number }
  | { status: 'failed'; error: string }

// Copies a file under a temporary name, then renames it into place, so a
// pulled drive never leaves a half-written file under a real name.
// Async so a first copy of a few hundred MB to a slow drive never freezes
// the app.
async function copyAtomic(from: string, to: string): Promise<void> {
  const partial = `${to}.partial`
  await copyFile(from, partial)
  await rename(partial, to)
}

function removePartials(dir: string): void {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.partial')) rmSync(join(dir, name), { force: true })
  }
}

export async function mirrorBackups(opts: MirrorOptions): Promise<MirrorResult> {
  // An unplugged drive's mount point is simply gone. Never create the
  // picked folder itself: on macOS that would write onto the boot drive
  // under /Volumes.
  if (!existsSync(opts.picked)) return { status: 'unreachable' }
  const libDir = mirrorLibraryDir(opts.picked)
  const artDir = mirrorArtworkDir(opts.picked)
  try {
    mkdirSync(libDir, { recursive: true })
    mkdirSync(artDir, { recursive: true })
    removePartials(libDir)
    removePartials(artDir)

    const local = listBackups(opts.localBackupDir)
    const there = new Set(listBackups(libDir).map((b) => b.id))
    const missing = local.filter((b) => !there.has(b.id))

    const coversThere = new Set(readdirSync(artDir))
    const coversMissing = existsSync(opts.localArtworkDir)
      ? readdirSync(opts.localArtworkDir).filter((n) => n.endsWith('.jpg') && !coversThere.has(n))
      : []

    const coverBytes = coversMissing.reduce(
      (sum, n) => sum + statSync(join(opts.localArtworkDir, n)).size,
      0
    )
    const needed =
      missing.reduce((sum, b) => sum + b.bytes, 0) +
      coverBytes +
      (opts.reserveBytes ?? DEFAULT_RESERVE_BYTES)
    const free = (opts.freeBytes ?? freeBytesAt)(libDir)
    if ((missing.length > 0 || coversMissing.length > 0) && free < needed) {
      return { status: 'skipped-low-space', freeBytes: free, neededBytes: needed }
    }

    // Covers first: a backup listed there should never name a cover that
    // has not arrived yet.
    for (const name of coversMissing) {
      await copyAtomic(join(opts.localArtworkDir, name), join(artDir, name))
    }

    const copied: string[] = []
    // Oldest first, so an interrupted run leaves the older ones complete.
    for (const b of [...missing].reverse()) {
      const dest = join(libDir, `${b.id}.db`)
      await copyAtomic(b.path, dest)
      if ((await sha256File(dest)) !== b.sha256) {
        rmSync(dest, { force: true })
        throw new Error(`The copy of ${b.id} did not match the original.`)
      }
      // Details last: a backup without them is never listed.
      await copyAtomic(join(dirname(b.path), `${b.id}.json`), join(libDir, `${b.id}.json`))
      copied.push(b.id)
    }

    pruneBackups(libDir, opts.now ?? new Date())
    return {
      status: 'ok',
      copied,
      coversCopied: coversMissing.length,
      newestId: local[0]?.id ?? null
    }
  } catch (err) {
    return { status: 'failed', error: (err as Error).message }
  }
}

// ── Covers on restore ────────────────────────────────────────────────────
// A backup restored from a second location (on a new computer, most
// likely) brings back the library but not the covers it names. They sit in
// the artwork folder beside that backup's folder; copy across the ones this
// computer is missing. Never overwrites a cover already here.

export function artworkBesideBackup(backupPath: string): string | null {
  const dir = dirname(backupPath)
  if (basename(dir) !== 'library') return null
  const art = join(dirname(dir), 'artwork')
  return existsSync(art) ? art : null
}

export async function restoreCovers(
  backupPath: string,
  localArtworkDir: string
): Promise<{ copied: number; missing: number }> {
  const source = artworkBesideBackup(backupPath)
  if (!source) return { copied: 0, missing: 0 }
  const db = new Database(backupPath, { readonly: true, fileMustExist: true })
  let hashes: string[]
  try {
    hashes = (
      db
        .prepare(`SELECT DISTINCT artwork_hash AS h FROM tracks WHERE artwork_hash IS NOT NULL`)
        .all() as { h: string }[]
    )
      .map((r) => r.h)
      // Hashes come from inside a file the DJ picked: only plain hex names
      // are ever turned into paths.
      .filter((h) => /^[0-9a-f]{16,128}$/i.test(h))
  } finally {
    db.close()
  }
  mkdirSync(localArtworkDir, { recursive: true })
  let copied = 0
  let missing = 0
  for (const hash of hashes) {
    for (const name of [`${hash}.jpg`, `${hash}_200.jpg`]) {
      const to = join(localArtworkDir, name)
      if (existsSync(to)) continue
      const from = join(source, name)
      if (!existsSync(from)) {
        if (!name.endsWith('_200.jpg')) missing++
        continue
      }
      await copyAtomic(from, to)
      copied++
    }
  }
  return { copied, missing }
}

export function newestBackupIn(dir: string): BackupEntry | null {
  return listBackups(dir)[0] ?? null
}
