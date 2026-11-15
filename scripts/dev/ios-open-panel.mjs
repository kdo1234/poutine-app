#!/usr/bin/env node
// Opens one object panel on a headless iPhone simulator and saves a screenshot.
//   node scripts/dev/ios-open-panel.mjs --kind report [--device "iPhone 17 Pro"] [--dry-run]
// Seeds <kind>_cfgcheck into the simulator's PoutineVault, commits it there, relaunches, opens
// poutine://object/<id>. Simulator only; never Simulator.app.
import { spawnSync } from 'node:child_process'
import { xcrunBin } from '../lib/systemBins.mjs'
import { gitBin } from '../lib/gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ensureParentInsideVault, ensurePrivateDirectory, writeFileAtomicSync } from '../../electron/atomicWrite.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { parseIosSmokeArgs, pickSimulator } from '../ios-smoke.mjs'
import { runWithTimeout, stepTimeoutsMs, xctestTimeoutArgs } from '../lib/runWithTimeout.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const now = '2026-11-01T09:00:00.000Z'
const baseKeys = new Set(['id', 'createdAt', 'updatedAt', 'pinned', 'archived'])

function tomlValue(field) {
  if (field.enumValues?.length) return JSON.stringify(field.enumValues[0])
  if (field.type === 'boolean') return 'false'
  if (field.type === 'number') return '0'
  if (field.type === 'string[]' || field.type === 'id[]') return '[]'
  if (field.type === 'date') return now.slice(0, 10)
  if (field.type === 'datetime') return now
  if (field.format === 'cron') return '"0 9 * * *"'
  return '"CFG check"'
}

/** One minimal valid file: base fields, required fields and the display field. */
export function panelFixture(kind, entry) {
  const id = `${kind}_cfgcheck`
  const lines = [`format = "poutine.${kind}.v1"`, `id = "${id}"`, `createdAt = ${now}`, `updatedAt = ${now}`, 'pinned = false', 'archived = false']
  for (const field of entry.schema.fields) {
    if (baseKeys.has(field.key)) continue
    if (field.required || field.key === entry.schema.displayField) lines.push(`${field.key} = ${tomlValue(field)}`)
  }
  const extension = String(entry.ext).replace(/^\./u, '')
  const text = extension === 'md' ? `+++\n${lines.join('\n')}\n+++\nCFG check body\n` : `${lines.join('\n')}\n`
  return { id, path: `${kind}/${id}.${extension}`, text }
}

async function step(command, args, timeoutMs, cwd = repoRoot, env = process.env) {
  const label = [command, ...args].join(' ')
  const result = await runWithTimeout(command, args, { cwd, timeoutMs, label, env })
  if (result.timedOut || result.status !== 0) throw new Error(`${label} failed`)
}

/** The link comes from the app's own codec (src/domain/objectReferenceLinks.ts), bundled on the fly: no second builder of the address. */
async function objectLink(id) {
  const result = await build({ entryPoints: [join(repoRoot, 'src', 'domain', 'objectReferenceLinks.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' })
  const owner = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
  return owner.objectReferenceUrl(id)
}

async function main() {
  const argv = process.argv.slice(2)
  const kindAt = argv.indexOf('--kind')
  const kind = kindAt >= 0 ? argv[kindAt + 1] : ''
  const kinds = JSON.parse(readFileSync(join(repoRoot, 'kinds', 'kinds.generated.json'), 'utf8')).kinds
  if (!kinds[kind]) throw new Error(`--kind must be one of: ${Object.keys(kinds).join(', ')}`)
  const options = parseIosSmokeArgs(argv.filter((arg, index) => index !== kindAt && index !== kindAt + 1), process.env)
  const fixture = panelFixture(kind, kinds[kind])
  const link = await objectLink(fixture.id)
  const shot = join(repoRoot, 'test-results', 'ios-panels', `${kind}.png`)
  if (argv.includes('--dry-run')) {
    console.log(JSON.stringify({ fixture, link, shot }, null, 1))
    return
  }
  const list = spawnSync(xcrunBin, ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8', timeout: 60_000 })
  const simulator = pickSimulator(JSON.parse(list.stdout || '{}'), options)
  const quick = stepTimeoutsMs.simctlQuick
  if (!simulator.booted) await step('xcrun', ['simctl', 'boot', simulator.udid], stepTimeoutsMs.simctlBoot)
  await step('xcrun', ['simctl', 'bootstatus', simulator.udid, '-b'], stepTimeoutsMs.simctlBootstatus)
  await step('xcrun', ['simctl', 'install', simulator.udid, options.appPath], quick)
  await step('xcrun', ['simctl', 'launch', '--terminate-running-process', simulator.udid, options.bundleId], quick)
  const data = spawnSync(xcrunBin, ['simctl', 'get_app_container', simulator.udid, options.bundleId, 'data'], { encoding: 'utf8', timeout: 30_000 }).stdout.trim()
  const vault = join(data, 'Documents', 'PoutineVault')
  for (let waited = 0; !existsSync(join(vault, '.poutine', 'bootstrap.json')) || !existsSync(join(vault, '.git', 'HEAD')); waited += 1) {
    if (waited > 90) throw new Error('the app did not bootstrap its vault within 90 s')
    await sleep(1000)
  }
  await step('xcrun', ['simctl', 'terminate', simulator.udid, options.bundleId], quick)
  ensureParentInsideVault(vault, fixture.path)
  writeFileAtomicSync(join(vault, fixture.path), fixture.text)
  await step('git', ['-C', vault, 'add', '--', fixture.path], quick)
  const staged = spawnSync(gitBin, ['-C', vault, 'diff', '--cached', '--quiet'])
  if (staged.status !== 0) await step('git', ['-C', vault, '-c', 'user.name=cfg-check', '-c', 'user.email=cfg-check@example.invalid', 'commit', '-m', `cfg check ${fixture.id}`], quick)
  ensurePrivateDirectory(dirname(shot))
  // A UI test opens the link through the system and saves the screenshot (simctl openurl stops at the "Open in Poutine?" dialog).
  await step('xcodebuild', [
    'test', '-project', 'ios/App/App/App.xcodeproj', '-scheme', 'AppUITests', '-configuration', 'Debug',
    '-destination', `platform=iOS Simulator,id=${simulator.udid}`,
    '-derivedDataPath', 'ios/App/DerivedData/simulator-ui-tests',
    '-only-testing', 'AppUITests/OpenPanelUITests/testOpenObjectLinkAndSaveScreenshot',
    ...xctestTimeoutArgs,
  ], stepTimeoutsMs.xcodebuildTest, repoRoot, { ...process.env, TEST_RUNNER_POUTINE_UI_TEST_OPEN_URL: link, TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_PATH: shot })
  console.log(shot)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
