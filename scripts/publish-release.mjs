#!/usr/bin/env node
// Plain JavaScript run directly by Node: return types cannot be declared.
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// ── Publish a macOS release to Backblaze B2 ───────────────────────────────
// Uploads the built DMG(s) and zip(s) to the public releases bucket, then
// the two pointer files LAST, so neither the website nor the auto-updater
// ever points at a file that is not there yet:
//
//   mac/DeepCrated-{version}-{arch}.dmg      one per arch found in --dir (website download)
//   mac/DeepCrated-{version}-{arch}.zip      same arches (what the auto-updater installs)
//   mac/<dmg or zip>.blockmap                when the build made one (smaller updates)
//   mac/latest-mac.yml                       electron-builder's update manifest, checked first
//   mac/latest.json                          { version, files, released_at, notes } — website
//
// latest-mac.yml is the one electron-builder wrote into --dir. It is
// checked before anything is uploaded: same version, and every file it
// names must be a DMG or zip being uploaded, with a matching sha512 and
// size. A stale manifest from an older build is refused.
//
// It refuses to overwrite: if any DMG, zip or blockmap for this version
// already exists in the bucket, nothing is uploaded. Bump the version instead.
//
// Credentials: read from .env.release (gitignored), or from the shell when
// a variable is already set there (the shell wins). Never from .env or
// .env.local — the script refuses to run if either holds a B2_ line, or if
// .env.release is not gitignored. Key values are never printed.
//
//   node scripts/publish-release.mjs --dir <electron-builder output dir>
//        [--notes "text" | --notes-file path] [--dry-run]
//
// This bucket is public and separate from the private audio buckets: it
// only ever receives the files listed above. B2 keys never go into the
// app or any build (electron-vite only inlines MAIN_VITE_*-style names).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const VARS = [
  'B2_RELEASES_KEY_ID',
  'B2_RELEASES_KEY',
  'B2_RELEASES_BUCKET',
  'B2_ENDPOINT',
  'B2_REGION'
]
const PREFIX = 'mac/'
const LATEST_KEY = `${PREFIX}latest.json`
const UPDATE_MANIFEST = 'latest-mac.yml'
const UPDATE_MANIFEST_KEY = `${PREFIX}${UPDATE_MANIFEST}`
const PRODUCT = 'DeepCrated'
const ARCHES = ['arm64', 'x64', 'universal']
const CONTENT_TYPES = {
  dmg: 'application/x-apple-diskimage',
  zip: 'application/zip',
  blockmap: 'application/octet-stream'
}

function fail(message) {
  console.error(`\npublish-release: ${message}`)
  process.exit(1)
}

// ── arguments ─────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { dir: null, notes: null, notesFile: null, dryRun: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--dir') args.dir = argv[++i]
    else if (a === '--notes') args.notes = argv[++i]
    else if (a === '--notes-file') args.notesFile = argv[++i]
    else fail(`unknown argument "${a}"`)
  }
  if (!args.dir) fail('--dir <electron-builder output folder> is required')
  if (args.notes !== null && args.notesFile !== null) fail('use --notes or --notes-file, not both')
  return args
}

// ── safety checks on where credentials can live ───────────────────────────

function checkSecretsPlacement() {
  for (const name of ['.env', '.env.local']) {
    const path = join(root, name)
    if (existsSync(path) && /^\s*(export\s+)?B2_/m.test(readFileSync(path, 'utf8'))) {
      fail(`${name} contains a B2_ variable. Move it to .env.release and remove it from ${name}.`)
    }
  }
  try {
    execFileSync('git', ['check-ignore', '-q', '.env.release'], { cwd: root, stdio: 'ignore' })
  } catch {
    fail('.env.release is not gitignored. Add it to .gitignore before publishing.')
  }
}

// Minimal KEY=VALUE reader for .env.release: comments and blank lines are
// skipped, optional quotes stripped. Values stay in memory only.
function readEnvRelease() {
  const path = join(root, '.env.release')
  const out = {}
  if (!existsSync(path)) return out
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (!m || line.trim().startsWith('#')) continue
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}

function loadConfig() {
  const file = readEnvRelease()
  const config = {}
  const sources = {}
  for (const name of VARS) {
    if (process.env[name]) {
      config[name] = process.env[name]
      sources[name] = 'shell'
    } else if (file[name]) {
      config[name] = file[name]
      sources[name] = '.env.release'
    }
  }
  const missing = VARS.filter((v) => !config[v])
  return { config, sources, missing }
}

// ── the files ─────────────────────────────────────────────────────────────

// One pass over the file: sha256 hex (our metadata and latest.json) and
// sha512 base64 (what electron-builder writes into latest-mac.yml).
function hashesOf(path) {
  return new Promise((resolvePromise, reject) => {
    const h256 = createHash('sha256')
    const h512 = createHash('sha512')
    createReadStream(path)
      .on('data', (chunk) => {
        h256.update(chunk)
        h512.update(chunk)
      })
      .on('error', reject)
      .on('end', () =>
        resolvePromise({ sha256: h256.digest('hex'), sha512: h512.digest('base64') })
      )
  })
}

async function findArtifacts(dir, version, ext) {
  const pattern = new RegExp(
    `^${PRODUCT}-${version.replace(/\./g, '\\.')}-(${ARCHES.join('|')})\\.${ext}$`
  )
  const found = []
  for (const name of readdirSync(dir).sort()) {
    const m = pattern.exec(name)
    if (!m) continue
    const path = join(dir, name)
    found.push({
      kind: ext,
      arch: m[1],
      name,
      path,
      key: `${PREFIX}${name}`,
      size: statSync(path).size,
      ...(await hashesOf(path))
    })
  }
  if (found.length === 0) fail(`no ${PRODUCT}-${version}-<arch>.${ext} in ${dir}`)
  return found
}

// The blockmap electron-builder writes next to a DMG or zip. Optional: the
// updater falls back to a full download without it.
function findBlockmaps(dir, artifacts) {
  const found = []
  for (const a of artifacts) {
    const name = `${a.name}.blockmap`
    const path = join(dir, name)
    if (!existsSync(path)) continue
    found.push({ kind: 'blockmap', name, path, key: `${PREFIX}${name}`, size: statSync(path).size })
  }
  return found
}

// Reads the latest-mac.yml electron-builder wrote and checks it against the
// files being uploaded. Its format is fixed and simple (version, a files
// list of url/sha512/size, path, sha512, releaseDate), so it is read with a
// few strict patterns rather than a YAML library. Returns the raw text,
// which is uploaded byte for byte.
function checkUpdateManifest(dir, version, dmgs, zips) {
  const path = join(dir, UPDATE_MANIFEST)
  if (!existsSync(path)) fail(`no ${UPDATE_MANIFEST} in ${dir}. Build with electron-builder --mac.`)
  const text = readFileSync(path, 'utf8')
  const stale = `${UPDATE_MANIFEST} in ${dir} does not match this build`

  const v = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text)
  if (!v || v[1] !== version) fail(`${stale}: version ${v?.[1] ?? 'missing'}, expected ${version}`)

  const byName = new Map([...dmgs, ...zips].map((a) => [a.name, a]))
  const entries = [
    ...text.matchAll(/^\s*-\s*url:\s*(\S+)\s*\n\s*sha512:\s*(\S+)\s*\n\s*size:\s*(\d+)\s*$/gm)
  ].map((m) => ({ url: m[1], sha512: m[2], size: Number(m[3]) }))
  const urlLines = (text.match(/^\s*-\s*url:/gm) ?? []).length
  if (entries.length === 0 || entries.length !== urlLines) {
    fail(`${UPDATE_MANIFEST}: could not read its files list (unexpected format)`)
  }
  for (const e of entries) {
    const a = byName.get(e.url)
    if (!a) fail(`${stale}: it lists ${e.url}, which is not a file being uploaded`)
    if (a.sha512 !== e.sha512 || a.size !== e.size) {
      fail(`${stale}: ${e.url} has a different sha512 or size than the file in ${dir}`)
    }
  }
  for (const z of zips) {
    if (!entries.some((e) => e.url === z.name)) fail(`${stale}: it does not list ${z.name}`)
  }
  const p = /^path:\s*(\S+)\s*$/m.exec(text)
  if (!p || !zips.some((z) => z.name === p[1])) {
    fail(`${stale}: its path (${p?.[1] ?? 'missing'}) is not one of the zips`)
  }
  return text
}

// ── bucket ────────────────────────────────────────────────────────────────

function makeClient(config) {
  return new S3Client({
    endpoint: config.B2_ENDPOINT,
    region: config.B2_REGION,
    credentials: {
      accessKeyId: config.B2_RELEASES_KEY_ID,
      secretAccessKey: config.B2_RELEASES_KEY
    },
    // B2's S3 API does not accept the SDK's newer default checksum headers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  })
}

// null when the object does not exist; its size and metadata when it does.
async function head(client, bucket, key) {
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    return { size: res.ContentLength, metadata: res.Metadata ?? {} }
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') return null
    throw new Error(`could not check ${key} (${err?.$metadata?.httpStatusCode ?? err?.name})`)
  }
}

// ── main ──────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const notes = args.notesFile ? readFileSync(resolve(args.notesFile), 'utf8').trim() : args.notes

  checkSecretsPlacement()
  const { config, sources, missing } = loadConfig()
  const dir = resolve(args.dir)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`--dir ${dir} is not a folder`)
  const dmgs = await findArtifacts(dir, version, 'dmg')
  const zips = await findArtifacts(dir, version, 'zip')
  const dmgArches = dmgs.map((d) => d.arch).join(',')
  const zipArches = zips.map((z) => z.arch).join(',')
  if (dmgArches !== zipArches) {
    fail(`the DMGs (${dmgArches}) and zips (${zipArches}) are not for the same arches`)
  }
  const updateManifest = checkUpdateManifest(dir, version, dmgs, zips)
  const blockmaps = findBlockmaps(dir, [...dmgs, ...zips])
  const binaries = [...dmgs, ...zips]

  console.log(
    `${args.dryRun ? 'DRY RUN — nothing will be uploaded' : 'Publishing'} ${PRODUCT} ${version}`
  )
  console.log(`  bucket:   ${config.B2_RELEASES_BUCKET ?? '(not set)'}`)
  console.log(`  endpoint: ${config.B2_ENDPOINT ?? '(not set)'}`)
  console.log(`  region:   ${config.B2_REGION ?? '(not set)'}`)
  const keyState = (v) => (config[v] ? `set (${sources[v]})` : 'not set')
  console.log(`  key id:   ${keyState('B2_RELEASES_KEY_ID')}; key: ${keyState('B2_RELEASES_KEY')}`)
  console.log('')
  for (const d of binaries) {
    console.log(`  ${d.path}`)
    console.log(
      `    -> ${d.key}  (${d.arch}, ${d.size.toLocaleString()} bytes, sha256 ${d.sha256})`
    )
  }
  for (const b of blockmaps) console.log(`    -> ${b.key}  (${b.size.toLocaleString()} bytes)`)
  if (blockmaps.length === 0)
    console.log('    (no blockmaps in --dir: updates will be full downloads)')
  console.log(`    then ${UPDATE_MANIFEST_KEY} (checked against the files above)`)

  const latest = {
    version,
    files: dmgs.map(({ arch, name, sha256, size }) => ({ arch, name, sha256, size })),
    released_at: new Date().toISOString(),
    notes: notes ?? null
  }
  console.log(`    then ${LATEST_KEY} (written last):`)
  console.log(
    JSON.stringify(latest, null, 2)
      .split('\n')
      .map((l) => `      ${l}`)
      .join('\n')
  )
  console.log('')

  if (missing.length > 0) {
    if (args.dryRun) {
      console.log(`Not checked against the bucket: missing ${missing.join(', ')}.`)
      console.log('Put them in .env.release (gitignored) to also check for existing files.')
      return
    }
    fail(`missing ${missing.join(', ')} (set them in .env.release or the shell)`)
  }

  const client = makeClient(config)
  const bucket = config.B2_RELEASES_BUCKET

  // Refuse to overwrite: check every versioned key before uploading any.
  const existing = []
  for (const d of [...binaries, ...blockmaps]) {
    if (await head(client, bucket, d.key)) existing.push(d.key)
  }
  if (existing.length > 0) {
    fail(`already in ${bucket}: ${existing.join(', ')}. Nothing uploaded; bump the version.`)
  }
  console.log(`Checked ${bucket}: no file for ${version} exists yet.`)
  if (args.dryRun) return

  const notWritten = `${UPDATE_MANIFEST} and latest.json NOT written.`
  for (const d of binaries) {
    console.log(`Uploading ${d.key} …`)
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: d.key,
        Body: createReadStream(d.path),
        ContentLength: d.size,
        ContentType: CONTENT_TYPES[d.kind],
        ContentDisposition: `attachment; filename="${basename(d.key)}"`,
        CacheControl: 'public, max-age=31536000, immutable',
        Metadata: { sha256: d.sha256 }
      })
    )
    const after = await head(client, bucket, d.key)
    if (!after || after.size !== d.size || after.metadata.sha256 !== d.sha256) {
      fail(`${d.key} did not verify after upload (size ${after?.size ?? 'missing'}). ${notWritten}`)
    }
    console.log(`  verified ${d.key}: ${after.size.toLocaleString()} bytes`)
  }

  for (const b of blockmaps) {
    console.log(`Uploading ${b.key} …`)
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: b.key,
        Body: readFileSync(b.path),
        ContentType: CONTENT_TYPES.blockmap,
        CacheControl: 'public, max-age=31536000, immutable'
      })
    )
    const after = await head(client, bucket, b.key)
    if (!after || after.size !== b.size) {
      fail(`${b.key} did not verify after upload (size ${after?.size ?? 'missing'}). ${notWritten}`)
    }
  }

  // The pointers, last. The updater's first: a failure here leaves the
  // website on the previous version too, rather than ahead of the updater.
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: UPDATE_MANIFEST_KEY,
      Body: updateManifest,
      ContentType: 'text/yaml',
      CacheControl: 'public, max-age=60'
    })
  )
  console.log(`Wrote ${UPDATE_MANIFEST_KEY} for ${version}.`)

  // Last: only now does the website see the new version.
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: LATEST_KEY,
      Body: JSON.stringify(latest, null, 2) + '\n',
      ContentType: 'application/json',
      CacheControl: 'public, max-age=60'
    })
  )
  console.log(`Wrote ${LATEST_KEY} for ${version}. Done.`)
}

main().catch((err) => fail(err?.message ?? String(err)))
