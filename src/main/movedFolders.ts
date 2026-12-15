// ── Library folders that moved ───────────────────────────────────────────
// After a restore on a new computer (or a drive that now mounts under
// another name), a library folder's path no longer exists, so every track
// in it looks missing. The DJ points DeepCrated at the folder's new place
// and the stored paths are repointed: no file is moved, renamed or changed.
//
// planRelocate checks the new place before anything changes: it must be a
// folder, must not overlap another library folder, and must not hold tracks
// the library already has at that path. It samples the tracks it would
// move and reports how many it actually found there, so the DJ can see a
// wrong pick before confirming.
//
// The caller manages the folder watcher around relocateRoot (stop, then
// start on the new path), the same way the folder rename does.

import { existsSync, statSync } from 'fs'
import { basename, resolve } from 'path'
import {
  countRepointConflicts,
  getAllRoots,
  getTrackPathsUnder,
  isPathUnder,
  markTrackFound,
  repointRootPath
} from './db'

export interface MissingRoot {
  id: number
  name: string
  path: string
  tracks: number
}

function withSlash(p: string): string {
  return p.endsWith('/') ? p : `${p}/`
}

// Library folders whose path is not on this computer right now. A folder on
// an unplugged drive shows up here too; the Settings text says to connect
// the drive rather than repoint it.
export function listMissingRoots(): MissingRoot[] {
  return getAllRoots()
    .filter((r) => !existsSync(r.path))
    .map((r) => ({
      id: r.id,
      name: r.name,
      path: r.path,
      tracks: getTrackPathsUnder(withSlash(r.path)).length
    }))
}

// How many tracks are checked at the new place before confirming.
const SAMPLE_SIZE = 25

export type RelocatePlan =
  | {
      ok: true
      rootId: number
      name: string
      oldPath: string
      newPath: string
      tracks: number
      checked: number
      found: number
    }
  | { ok: false; error: string }

export function planRelocate(rootId: number, chosen: string): RelocatePlan {
  const root = getAllRoots().find((r) => r.id === rootId)
  if (!root) return { ok: false, error: 'That library folder no longer exists.' }
  const newPath = resolve(chosen)
  if (!existsSync(newPath) || !statSync(newPath).isDirectory()) {
    return { ok: false, error: 'Choose a folder.' }
  }
  if (newPath === root.path) return { ok: false, error: 'That is where it already is.' }
  for (const other of getAllRoots()) {
    if (other.id === rootId) continue
    if (isPathUnder(newPath, other.path) || isPathUnder(other.path, newPath)) {
      return {
        ok: false,
        error: `That folder overlaps another library folder, "${other.name}".`
      }
    }
  }
  const oldPrefix = withSlash(root.path)
  const newPrefix = withSlash(newPath)
  const conflicts = countRepointConflicts(oldPrefix, newPrefix)
  if (conflicts > 0) {
    return {
      ok: false,
      error: `${conflicts} of these tracks are already in your library at the new place, probably from importing that folder on this computer. Remove that library folder first, then try again.`
    }
  }

  const tracks = getTrackPathsUnder(oldPrefix)
  // Spread across the folder rather than its first few files.
  const step = Math.max(1, Math.floor(tracks.length / SAMPLE_SIZE))
  const sample = tracks.filter((_, i) => i % step === 0).slice(0, SAMPLE_SIZE)
  const found = sample.filter((t) =>
    existsSync(newPrefix + t.filepath.slice(oldPrefix.length))
  ).length
  return {
    ok: true,
    rootId,
    name: root.name,
    oldPath: root.path,
    newPath,
    tracks: tracks.length,
    checked: sample.length,
    found
  }
}

export function relocateRoot(
  rootId: number,
  chosen: string
): { ok: true; tracksUpdated: number; found: number } | { ok: false; error: string } {
  const plan = planRelocate(rootId, chosen)
  if (!plan.ok) return plan
  // Keeps the name the DJ knows, unless it was simply the old folder's name.
  const name = plan.name === basename(plan.oldPath) ? basename(plan.newPath) : plan.name
  const { tracksUpdated } = repointRootPath(rootId, plan.oldPath, plan.newPath, name)
  // Tracks whose files are at the new place are no longer missing. Only
  // the flag: nothing is re-read from the files (see the rescan warning
  // after a restore).
  let found = 0
  for (const t of getTrackPathsUnder(withSlash(plan.newPath))) {
    if (existsSync(t.filepath)) {
      markTrackFound(t.filepath)
      found++
    }
  }
  return { ok: true, tracksUpdated, found }
}
