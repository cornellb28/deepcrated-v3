import { test, expect } from '@playwright/test'
import Database from 'better-sqlite3'
import {
  migrateStages,
  needsStagesMigration,
  STAGES_MIGRATION_VERSION,
  TAGGED_STAGE_COLOR
} from '../../src/main/stagesMigration'

// A minimal library at user_version 2 with the four seeded stages.
function makeLibrary(boards: [string, string][]): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '#888888',
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL DEFAULT 1 REFERENCES boards(id),
      updated_at TEXT NOT NULL DEFAULT '2000-01-01 00:00:00'
    );
  `)
  const insert = db.prepare('INSERT INTO boards (name, color, position) VALUES (?, ?, ?)')
  boards.forEach(([name, color], i) => insert.run(name, color, i))
  db.pragma('foreign_keys = ON')
  db.pragma('user_version = 2')
  return db
}

const SEEDED: [string, string][] = [
  ['Untagged', '#888780'],
  ['Tagged', '#378ADD'],
  ['Crate ready', '#1D9E75'],
  ['Gig ready', '#7F77DD']
]

test('folds Crate ready and Gig ready into Tagged and recolors Tagged', () => {
  const db = makeLibrary(SEEDED)
  const addTrack = db.prepare('INSERT INTO tracks (board_id) VALUES (?)')
  ;[1, 1, 2, 3, 3, 4].forEach((b) => addTrack.run(b))

  const result = migrateStages(db)

  expect(result).toEqual({ ran: true, tracksMoved: 3, stagesRemoved: 2 })
  expect(db.prepare('SELECT name, color FROM boards ORDER BY position').all()).toEqual([
    { name: 'Untagged', color: '#888780' },
    { name: 'Tagged', color: TAGGED_STAGE_COLOR }
  ])
  expect(
    db.prepare('SELECT board_id, count(*) AS n FROM tracks GROUP BY board_id ORDER BY board_id').all()
  ).toEqual([
    { board_id: 1, n: 2 },
    { board_id: 2, n: 4 }
  ])
  // Only the moved tracks get a new updated_at, so sync sees exactly them.
  expect(
    (db.prepare("SELECT count(*) AS n FROM tracks WHERE updated_at <> '2000-01-01 00:00:00'").get() as { n: number }).n
  ).toBe(3)
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(STAGES_MIGRATION_VERSION)
})

test('keeps a reversible record of what it changed', () => {
  const db = makeLibrary(SEEDED)
  db.prepare('INSERT INTO tracks (board_id) VALUES (3), (4)').run()
  migrateStages(db)

  const backup = db
    .prepare('SELECT kind, row_id, board_id, name FROM _stages_backup_v3 ORDER BY kind, row_id')
    .all()
  expect(backup).toEqual([
    { kind: 'board', row_id: 3, board_id: 3, name: 'Crate ready' },
    { kind: 'board', row_id: 4, board_id: 4, name: 'Gig ready' },
    { kind: 'track', row_id: 1, board_id: 3, name: null },
    { kind: 'track', row_id: 2, board_id: 4, name: null }
  ])
})

test('runs once', () => {
  const db = makeLibrary(SEEDED)
  migrateStages(db)
  expect(needsStagesMigration(db)).toBe(false)
  expect(migrateStages(db)).toEqual({ ran: false, tracksMoved: 0, stagesRemoved: 0 })
})

test('leaves a renamed Tagged stage alone, but records the version', () => {
  const db = makeLibrary([
    ['Untagged', '#888780'],
    ['Ready to tag', '#378ADD'],
    ['Crate ready', '#1D9E75'],
    ['Gig ready', '#7F77DD']
  ])
  db.prepare('INSERT INTO tracks (board_id) VALUES (3)').run()

  expect(migrateStages(db)).toEqual({ ran: true, tracksMoved: 0, stagesRemoved: 0 })
  expect((db.prepare('SELECT count(*) AS n FROM boards').get() as { n: number }).n).toBe(4)
  expect(Number(db.pragma('user_version', { simple: true }))).toBe(STAGES_MIGRATION_VERSION)
})

test('does not run before the delimiter migration', () => {
  const db = makeLibrary(SEEDED)
  db.pragma('user_version = 1')
  expect(needsStagesMigration(db)).toBe(false)
})

// Opt-in dry run against a COPY of a real library:
//   STAGES_MIGRATION_COPY=/path/to/copy.db npx playwright test --project=unit stagesMigration
test('real library copy (opt-in)', () => {
  const path = process.env.STAGES_MIGRATION_COPY
  test.skip(!path, 'set STAGES_MIGRATION_COPY to a copy of library.db')
  const db = new Database(path as string)
  const before = db.prepare('SELECT board_id, count(*) AS n FROM tracks GROUP BY board_id').all()
  const result = migrateStages(db)
  const after = db.prepare('SELECT board_id, count(*) AS n FROM tracks GROUP BY board_id').all()
  const boards = db.prepare('SELECT id, name, color, position FROM boards ORDER BY position').all()
  console.log(JSON.stringify({ before, result, after, boards }))
  const fk = db.prepare('PRAGMA foreign_key_check').all()
  expect(fk).toEqual([])
  db.close()
})
