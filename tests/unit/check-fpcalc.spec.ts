import { test, expect } from '@playwright/test'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { REPO_ROOT } from '../helpers/paths'

// scripts/check-fpcalc.mjs, the electron-builder afterPack hook that fails a
// build whose packaged app has no working fpcalc.

type Hook = (context: unknown) => Promise<void>
const ARM64 = 3
const X64 = 1

async function hook(): Promise<Hook> {
  const m = await import(pathToFileURL(join(REPO_ROOT, 'scripts', 'check-fpcalc.mjs')).href)
  return m.afterPack as Hook
}

let out: string
test.beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'check-fpcalc-'))
})
test.afterEach(() => rmSync(out, { recursive: true, force: true }))

// A fake packaged mac app; returns where fpcalc goes inside it.
function macApp(): string {
  const dir = join(out, 'DeepCrated.app', 'Contents', 'Resources', 'fpcalc')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'fpcalc')
}

const ctx = (arch: number): Record<string, unknown> => ({
  appOutDir: out,
  electronPlatformName: 'darwin',
  arch,
  packager: { appInfo: { productFilename: 'DeepCrated' } }
})

test('a packaged app without fpcalc fails the build, naming the fetch command', async () => {
  macApp()
  await expect((await hook())(ctx(ARM64))).rejects.toThrow(
    /no fpcalc for darwin-arm64.*fetch-fpcalc\.mjs darwin-arm64/
  )
})

test('an fpcalc without the executable bit fails the build', async () => {
  writeFileSync(macApp(), 'x')
  chmodSync(join(out, 'DeepCrated.app/Contents/Resources/fpcalc/fpcalc'), 0o644)
  await expect((await hook())(ctx(ARM64))).rejects.toThrow(/not executable/)
})

test('an fpcalc that cannot run on this host is only checked for presence', async () => {
  test.skip(process.platform !== 'darwin', 'host-matching is only meaningful on a mac')
  const exe = macApp()
  writeFileSync(exe, 'not a binary')
  chmodSync(exe, 0o755)
  // Whichever arch this machine is not, so the hook does not try to run it.
  const other = process.arch === 'arm64' ? X64 : ARM64
  await expect((await hook())(ctx(other))).resolves.toBeUndefined()
})

test('a file that is not fpcalc fails the build when it can be run', async () => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'needs an arm64 mac')
  const exe = macApp()
  writeFileSync(exe, '#!/bin/sh\necho "fpcalc version 0.0.1"\n')
  chmodSync(exe, 0o755)
  await expect((await hook())(ctx(ARM64))).rejects.toThrow(/reports 0\.0\.1, expected 1\.6\.1/)
})

test('the fetched, pinned fpcalc passes', async () => {
  const fetched = join(REPO_ROOT, 'resources', 'fpcalc', 'darwin-arm64', 'fpcalc')
  test.skip(
    process.platform !== 'darwin' || process.arch !== 'arm64' || !existsSync(fetched),
    'needs an arm64 mac with node scripts/fetch-fpcalc.mjs darwin-arm64 run'
  )
  const exe = macApp()
  copyFileSync(fetched, exe)
  chmodSync(exe, 0o755)
  await expect((await hook())(ctx(ARM64))).resolves.toBeUndefined()
})
