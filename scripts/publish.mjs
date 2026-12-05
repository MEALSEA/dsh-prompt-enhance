#!/usr/bin/env node
// Staged release helper for the npm artifact of this DSH bundle.
//
//   node scripts/publish.mjs stage     # build .pkg + tarball in dist/, print checksums
//   node scripts/publish.mjs check     # preflight: manifest, patch name, files, secrets
//   node scripts/publish.mjs publish   # the only step that touches the registry
//   node scripts/publish.mjs verify    # post-publish: registry metadata + tarball integrity
//
// The repository manifest stays `@local/prompt-enhance` + private so the same
// checkout can be installed as a local path bundle. The npm artifact is the
// same files under the public name, and its cordis.patch.yml is rewritten to
// name that public package (a patch that still said `@local/...` would not
// resolve once the bundle is installed from the registry).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const PUBLIC_NAME = '@mealsea/dsh-prompt-enhance'
const OUT = '.pkg'
const DIST = 'dist'
const REPO_NAME = '@local/prompt-enhance'

const mode = process.argv[2] || 'stage'
const otp = (process.argv.find((arg) => arg.startsWith('--otp=')) || '').slice('--otp='.length)

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function fail(message) {
  console.error('FAIL ' + message)
  process.exitCode = 1
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function copyInto(from, to) {
  if (!existsSync(from)) throw new Error('missing file: ' + from)
  cpSync(from, to, { recursive: true })
}

function stagePackage() {
  const pkg = readJson('package.json')
  if (!pkg.version) throw new Error('package.json has no version')

  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(OUT, { recursive: true })

  for (const file of [
    'index.js',
    'client.js',
    'cordis.patch.yml',
    'icon.svg',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'CHANGELOG.md',
  ]) {
    copyInto(file, join(OUT, file))
  }
  for (const dir of ['locale', 'docs', 'test']) {
    copyInto(dir, join(OUT, dir))
  }
  // npm renders README.md on the package page: ship the English one.
  copyInto('README.en.md', join(OUT, 'README.md'))

  // The patch has to name the package that will actually be installed.
  const patch = readFileSync(join(OUT, 'cordis.patch.yml'), 'utf8')
  writeFileSync(join(OUT, 'cordis.patch.yml'), patch.split(REPO_NAME).join(PUBLIC_NAME))

  const staged = {
    ...pkg,
    name: PUBLIC_NAME,
    description:
      'DeepSeek Harness plugin: rewrites the composer draft in place with your own model, previews the result, and writes it back only after you confirm.',
    scripts: { test: 'node test/host.mjs && node test/smoke.mjs' },
    publishConfig: { access: 'public' },
  }
  delete staged.private
  delete staged.files
  writeFileSync(join(OUT, 'package.json'), JSON.stringify(staged, null, 2) + '\n')

  return { version: pkg.version }
}

function packTarball(version) {
  mkdirSync(DIST, { recursive: true })
  const run = spawnSync(npm, ['pack', OUT, '--pack-destination', DIST, '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  if (run.status !== 0) throw new Error('npm pack failed: ' + (run.stderr || run.stdout))
  const info = JSON.parse(run.stdout)[0]
  const file = join(DIST, info.filename)
  const bytes = readFileSync(file)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { file, filename: info.filename, bytes: bytes.length, sha256, entries: info.entryCount, version }
}

const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /npm_[A-Za-z0-9]{20,}/,
  /sk-[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /C:\\\\Users\\\\/i,
  /D:\\\\[A-Za-z0-9_]+\\\\/i,
]

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

function check() {
  const { version } = stagePackage()
  const packed = packTarball(version)

  const pkg = readJson(join(OUT, 'package.json'))
  if (pkg.name !== PUBLIC_NAME) fail(`staged name is ${pkg.name}, expected ${PUBLIC_NAME}`)
  if (pkg.version !== version) fail(`staged version is ${pkg.version}, expected ${version}`)
  if ('private' in pkg) fail('staged package is still private')
  if (pkg.publishConfig?.access !== 'public') fail('staged package is not marked public')

  const patch = readFileSync(join(OUT, 'cordis.patch.yml'), 'utf8')
  if (!patch.includes(`name: '${PUBLIC_NAME}'`)) fail(`cordis.patch.yml does not name ${PUBLIC_NAME}`)

  for (const file of [
    'index.js',
    'client.js',
    'cordis.patch.yml',
    'README.md',
    'LICENSE',
    'icon.svg',
    'locale/zh.json',
    'locale/en.json',
    'docs/DETAIL.md',
    'docs/prompt-enhance-plugin-dev.md',
    'test/host.mjs',
    'test/smoke.mjs',
  ]) {
    if (!existsSync(join(OUT, file))) fail(`staged package is missing ${file}`)
  }

  for (const file of walk(OUT)) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(text)) fail(`possible secret or local path in ${file}: ${pattern}`)
    }
  }

  const manifest = JSON.parse(readFileSync(join(OUT, 'package.json'), 'utf8'))
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('manifest lost dsh.bundle.patch')
  if (!manifest.exports?.['.'] || !manifest.exports?.['./client']) fail('manifest lost exports')

  console.log(`staged ${PUBLIC_NAME}@${version} -> ${packed.file}`)
  console.log(`  size=${packed.bytes} bytes sha256=${packed.sha256} entries=${packed.entries}`)
  if (process.exitCode) {
    console.error('check failed')
    return
  }
  console.log('check passed: manifest, patch name, files, exports and secret scan')
}

function publish() {
  const { version } = stagePackage()
  const args = ['publish', OUT, '--access', 'public']
  if (otp) args.push('--otp', otp)
  const run = spawnSync(npm, args, { stdio: 'inherit', shell: process.platform === 'win32' })
  if (run.status !== 0) {
    console.error(`\npublish failed (exit ${run.status}). Staged files remain in ${OUT}/`)
    process.exit(run.status ?? 1)
  }
  console.log(`\npublished ${PUBLIC_NAME}@${version}`)
}

async function verify() {
  const wantVersion = process.argv[3] || readJson('package.json').version
  const meta = spawnSync(npm, ['view', PUBLIC_NAME, 'version', 'dist.tarball', 'dist.integrity', '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  if (meta.status !== 0) throw new Error('npm view failed: ' + (meta.stderr || meta.stdout))
  const info = JSON.parse(meta.stdout)
  if (info.version !== wantVersion) throw new Error(`registry has ${info.version}, expected ${wantVersion}`)

  const response = await fetch(info['dist.tarball'])
  if (!response.ok) throw new Error(`tarball download failed: ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  if (integrity !== info['dist.integrity']) throw new Error('downloaded tarball does not match dist.integrity')

  mkdirSync(DIST, { recursive: true })
  const file = join(DIST, `published-${PUBLIC_NAME.replace('/', '-')}-${wantVersion}.tgz`)
  writeFileSync(file, bytes)
  mkdirSync(join(DIST, 'verify'), { recursive: true })
  const untar = spawnSync('tar', ['-xzf', file, '-C', join(DIST, 'verify')], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  if (untar.status !== 0) throw new Error('tar failed: ' + (untar.stderr || untar.stdout))

  const published = readJson(join(DIST, 'verify', 'package', 'package.json'))
  if (published.name !== PUBLIC_NAME) throw new Error(`published name is ${published.name}`)
  if (published.version !== wantVersion) throw new Error(`published version is ${published.version}`)
  const patch = readFileSync(join(DIST, 'verify', 'package', 'cordis.patch.yml'), 'utf8')
  if (!patch.includes(`name: '${PUBLIC_NAME}'`)) throw new Error('published patch names the wrong package')

  console.log(`registry ok: ${PUBLIC_NAME}@${wantVersion}`)
  console.log(`  tarball=${info['dist.tarball']}`)
  console.log(`  integrity verified (${bytes.length} bytes, extracted to ${join(DIST, 'verify')})`)
}

async function main() {
  if (mode === 'stage') {
    const { version } = stagePackage()
    const packed = packTarball(version)
    console.log(`staged ${PUBLIC_NAME}@${version} -> ${packed.file}`)
    console.log(`  size=${packed.bytes} bytes sha256=${packed.sha256} entries=${packed.entries}`)
  } else if (mode === 'check') {
    check()
  } else if (mode === 'publish') {
    publish()
  } else if (mode === 'verify') {
    await verify()
  } else {
    console.error('usage: node scripts/publish.mjs stage|check|publish|verify')
    process.exit(1)
  }
}

await main()
