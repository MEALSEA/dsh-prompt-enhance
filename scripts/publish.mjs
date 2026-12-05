#!/usr/bin/env node
// Stage the DSH bundle as a publishable npm package and publish it.
// The repository manifest stays `@local/prompt-enhance` + private so it can be
// installed as a local path bundle; the npm artifact is the same files under
// the public name.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const PUBLIC_NAME = '@mealsea/dsh-prompt-enhance'
const OUT = '.pkg'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
if (!pkg.version) throw new Error('package.json has no version')

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const files = [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'icon.svg',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'CHANGELOG.md',
]
for (const file of files) {
  if (!existsSync(file)) throw new Error('missing runtime file: ' + file)
  cpSync(file, `${OUT}/${file}`)
}
for (const dir of ['locale', 'docs', 'test']) {
  if (existsSync(dir)) cpSync(dir, `${OUT}/${dir}`, { recursive: true })
}
// npm shows README.md on the package page: publish the English one.
cpSync('README.en.md', `${OUT}/README.md`)

const staged = {
  ...pkg,
  name: PUBLIC_NAME,
  private: undefined,
  description:
    'DeepSeek Harness plugin: improves the composer draft in place with your own model, preview-and-apply, model picker, theme and language aware.',
  scripts: { test: 'node test/host.mjs && node test/smoke.mjs' },
  files: undefined,
  publishConfig: { access: 'public' },
}
delete staged.private
delete staged.files
writeFileSync(`${OUT}/package.json`, JSON.stringify(staged, null, 2) + '\n')

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const args = ['publish', OUT, '--access', 'public']
if (process.argv.includes('--dry-run')) args.push('--dry-run')
const run = spawnSync(npm, args, { stdio: 'inherit', shell: process.platform === 'win32' })
if (run.status !== 0) {
  console.error(`\npublish failed (exit ${run.status}). Staged files remain in ${OUT}/`)
  process.exit(run.status ?? 1)
}
console.log(`\npublished ${PUBLIC_NAME}@${pkg.version}`)
