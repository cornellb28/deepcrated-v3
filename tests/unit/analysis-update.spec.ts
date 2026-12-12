import { test, expect } from '@playwright/test'
import { analysisUpdate } from '../../src/main/analysisUpdate'

// Analysis never writes energy: it is the DJ's own rating
// (src/main/analysisUpdate.ts).

test('analysis never writes energy', () => {
  const payload = analysisUpdate(
    1,
    { title: 'T', artist: 'A', genre: 'House', comment: null, artwork_path: null },
    { bpm: 124, key_camelot: '8A' }
  )
  expect('energy' in payload).toBe(false)
  expect(payload).toMatchObject({ id: 1, bpm: 124, key_camelot: '8A' })
  // Missing values stay missing (undefined = leave the column alone).
  const sparse = analysisUpdate(
    2,
    {
      title: undefined,
      artist: undefined,
      genre: undefined,
      comment: undefined,
      artwork_path: null
    },
    { bpm: 100, key_camelot: undefined }
  )
  expect(sparse.title).toBeUndefined()
  expect(sparse.key_camelot).toBeUndefined()
})
