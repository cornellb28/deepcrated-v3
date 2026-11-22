// Plain JavaScript loaded by electron-builder: return types cannot be declared.
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// ── electron-builder afterPack hook: the packaged app must contain fpcalc ──
// Wired in electron-builder.yml (afterPack). Every build path runs
// electron-builder (npm run build:mac, the release workflow, a hand-run
// npx electron-builder), so this is the one place that stops any build from
// shipping without the bundled Chromaprint fpcalc. A missing folder in
// extraResources is only a warning to electron-builder; here it fails the
// build.
//
// Checks, for the platform and arch being packaged:
//   - <resources>/fpcalc/fpcalc(.exe) exists and is a file
//   - it is executable (not checked on Windows)
//   - when it can run on this machine (same platform and arch as the
//     build host), `fpcalc -version` reports the version pinned in
//     scripts/fetch-fpcalc.mjs
//
// Fix a failure with: node scripts/fetch-fpcalc.mjs <platform>-<arch>

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// builder-util's Arch enum, by value.
const ARCH_NAMES = ['ia32', 'x64', 'armv7l', 'arm64', 'universal']

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// Read, not imported: importing fetch-fpcalc.mjs would run its downloads.
function pinnedVersion() {
  const script = readFileSync(join(root, 'scripts', 'fetch-fpcalc.mjs'), 'utf8')
  const v = /FPCALC_VERSION = '([^']+)'/.exec(script)?.[1]
  if (!v) throw new Error('check-fpcalc: could not read FPCALC_VERSION from fetch-fpcalc.mjs')
  return v
}

export function resourcesDir(context) {
  const platform = context.electronPlatformName
  if (platform === 'darwin' || platform === 'mas') {
    const app = `${context.packager.appInfo.productFilename}.app`
    return join(context.appOutDir, app, 'Contents', 'Resources')
  }
  return join(context.appOutDir, 'resources')
}

export async function afterPack(context) {
  const platform = context.electronPlatformName === 'mas' ? 'darwin' : context.electronPlatformName
  const arch = ARCH_NAMES[context.arch] ?? String(context.arch)
  const target = `${platform}-${arch}`
  const fix = `Run: node scripts/fetch-fpcalc.mjs ${target}`

  // TODO(fpcalc): a universal mac build would need both pinned binaries
  // merged with lipo. Nothing builds universal yet, so refuse rather than
  // ship one arch's binary in a universal app.
  if (arch === 'universal') {
    throw new Error(
      'check-fpcalc: universal mac builds are not supported yet (no universal fpcalc).'
    )
  }

  const exe = join(resourcesDir(context), 'fpcalc', platform === 'win32' ? 'fpcalc.exe' : 'fpcalc')
  if (!existsSync(exe) || !statSync(exe).isFile()) {
    throw new Error(`check-fpcalc: the packaged app has no fpcalc for ${target} (${exe}). ${fix}`)
  }
  if (platform !== 'win32' && (statSync(exe).mode & 0o111) === 0) {
    throw new Error(`check-fpcalc: ${exe} is not executable. ${fix}`)
  }

  const expected = pinnedVersion()
  if (platform !== process.platform || arch !== process.arch) {
    console.log(
      `  • check-fpcalc: ${target} fpcalc present; not run (build host is ${process.platform}-${process.arch})`
    )
    return
  }
  let out
  try {
    out = execFileSync(exe, ['-version'], { timeout: 10_000, encoding: 'utf8' })
  } catch (err) {
    throw new Error(`check-fpcalc: ${exe} did not run (${err.message}). ${fix}`)
  }
  const version = /fpcalc version (\S+)/.exec(out)?.[1]
  if (version !== expected) {
    throw new Error(
      `check-fpcalc: ${exe} reports ${version ?? 'no version'}, expected ${expected}. ${fix}`
    )
  }
  console.log(`  • check-fpcalc: ${target} fpcalc ${version} present and runs`)
}

export default afterPack
