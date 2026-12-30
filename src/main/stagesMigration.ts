import type Database from 'better-sqlite3'
import { DELIMITER_MIGRATION_VERSION } from './syncSchema'

// ── Two stages (user_version 3) ──────────────────────────────────────────
// The workflow stages went from four (Untagged → Tagged → Crate ready → Gig
// ready) to two: Untagged and Tagged. Stages are rows in `boards` and every
// track points at one through tracks.board_id (NOT NULL, foreign key), so:
//
//   1. every track in "Crate ready" or "Gig ready" moves to "Tagged",
//   2. those two board rows are deleted,
//   3. "Tagged" takes the old "Crate ready" green (#1D9E75).
//
// Reversible by hand: before anything changes, the moved tracks' old
// board_id and the deleted board rows are copied into _stages_backup_v3
// (same idea as _delimiter_backup_v2). db.ts also snapshots the whole file
// before this runs. The seed in db.ts was trimmed to the same two rows, or
// INSERT OR IGNORE would bring the deleted ones back on the next launch.
//
// Matching is by the seeded names. A DJ who renamed a stage keeps it: only
// rows still called "Crate ready" / "Gig ready" are folded in. If "Tagged"
// itself was renamed there is nowhere safe to move tracks to, so nothing
// changes and the version is still recorded (the DJ's own setup stands).

export const STAGES_MIGRATION_VERSION = 3

const REMOVED_STAGE_NAMES = ['Crate ready', 'Gig ready'] as const
const TAGGED_STAGE_NAME = 'Tagged'
export const TAGGED_STAGE_COLOR = '#1D9E75'

export interface StagesMigrationResult {
  ran: boolean
  tracksMoved: number
  stagesRemoved: number
}

export function needsStagesMigration(db: Database.Database): boolean {
  const version = Number(db.pragma('user_version', { simple: true }))
  // Runs after the delimiter migration, never before it.
  return version >= DELIMITER_MIGRATION_VERSION && version < STAGES_MIGRATION_VERSION
}

export function migrateStages(db: Database.Database): StagesMigrationResult {
  if (!needsStagesMigration(db)) return { ran: false, tracksMoved: 0, stagesRemoved: 0 }

  let tracksMoved = 0
  let stagesRemoved = 0

  const run = db.transaction(() => {
    const tagged = db.prepare('SELECT id FROM boards WHERE name = ?').get(TAGGED_STAGE_NAME) as
      | { id: number }
      | undefined

    if (tagged) {
      const placeholders = REMOVED_STAGE_NAMES.map(() => '?').join(', ')
      const removed = db
        .prepare(`SELECT id, name, color, position FROM boards WHERE name IN (${placeholders})`)
        .all(...REMOVED_STAGE_NAMES) as { id: number; name: string; color: string; position: number }[]

      db.exec(`
        CREATE TABLE IF NOT EXISTS _stages_backup_v3 (
          kind       TEXT    NOT NULL CHECK (kind IN ('track', 'board')),
          row_id     INTEGER NOT NULL,
          board_id   INTEGER,
          name       TEXT,
          color      TEXT,
          position   INTEGER,
          PRIMARY KEY (kind, row_id)
        )
      `)

      const backupBoard = db.prepare(
        `INSERT OR IGNORE INTO _stages_backup_v3 (kind, row_id, board_id, name, color, position)
         VALUES ('board', @id, @id, @name, @color, @position)`
      )
      const backupTracks = db.prepare(
        `INSERT OR IGNORE INTO _stages_backup_v3 (kind, row_id, board_id)
         SELECT 'track', id, board_id FROM tracks WHERE board_id = ?`
      )
      const moveTracks = db.prepare(
        `UPDATE tracks SET board_id = ?, updated_at = datetime('now') WHERE board_id = ?`
      )
      const deleteBoard = db.prepare('DELETE FROM boards WHERE id = ?')

      for (const board of removed) {
        backupBoard.run(board)
        backupTracks.run(board.id)
        tracksMoved += moveTracks.run(tagged.id, board.id).changes
        stagesRemoved += deleteBoard.run(board.id).changes
      }

      db.prepare('UPDATE boards SET color = ? WHERE id = ?').run(TAGGED_STAGE_COLOR, tagged.id)
    }

    db.pragma(`user_version = ${STAGES_MIGRATION_VERSION}`)
  })
  run()

  return { ran: true, tracksMoved, stagesRemoved }
}
