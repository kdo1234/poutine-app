import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { hasCapacitorLiveServer } from './build-mode.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const distMobile = resolve(root, 'dist/mobile')
const iosPublic = resolve(root, 'ios/App/App/App/public')
const capacitorConfigPath = resolve(root, 'ios/App/App/App/capacitor.config.json')

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    env,
  })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

export function environmentForXcodeBundle(env) {
  if (env.CONFIGURATION !== 'Release') return { ...env }
  const next = { ...env, POUTINE_MOBILE_ENV: 'prod' }
  delete next.POUTINE_CAP_LIVE
  return next
}

// Same text as scripts/assert-no-capacitor-live-server.mjs. That script runs
// from `npm run mobile:prod`; a Release Xcode phase runs this guard too.
export function releaseLiveServerError(env, config, configPath) {
  if (env.CONFIGURATION !== 'Release' || !hasCapacitorLiveServer(config)) return null
  return `Production mobile build blocked: ${configPath} contains server.url (${config.server.url}). Run a non-live mobile sync/build first.`
}

function ensureLivePlaceholder() {
  if (!existsSync(iosPublic)) {
    mkdirSync(iosPublic, { recursive: true })
    writeFileSync(
      resolve(iosPublic, 'index.html'),
      '<!doctype html><meta charset="utf-8"><title>Poutine (live reload)</title>\n',
    )
  }
}

function publishMobileBundle() {
  rmSync(iosPublic, { recursive: true, force: true })
  cpSync(distMobile, iosPublic, { recursive: true })
}

function readCapacitorConfig() {
  return {
    configPath: capacitorConfigPath,
    config: JSON.parse(readFileSync(capacitorConfigPath, 'utf8')),
  }
}

export function runXcodeMobileBundle({
  env = process.env,
  runCommand = run,
  readConfig = readCapacitorConfig,
  distMobileExists = () => existsSync(distMobile),
  publishBundle = publishMobileBundle,
  prepareLivePlaceholder = ensureLivePlaceholder,
} = {}) {
  const effective = environmentForXcodeBundle(env)
  // In live-reload mode the app loads its JS from the dev server (capacitor
  // server.url), so the bundled web app is never read. Building it is wasted
  // work — and worse, any transient `tsc`/`vite` error in the project would fail
  // the native build and silently leave the previous .app installed, so native
  // (Swift) changes would never reach the device. Skip the web bundle entirely
  // for live runs and only refresh the native-side Capacitor config.
  // A Release archive never takes this path: POUTINE_CAP_LIVE is removed above.
  if (effective.POUTINE_CAP_LIVE === '1') {
    console.log('[xcode-mobile-bundle] POUTINE_CAP_LIVE=1 — skipping web bundle build; app loads JS from the live dev server.')
    prepareLivePlaceholder()
    runCommand(process.execPath, ['scripts/patch-ios-config.mjs'], effective)
    return
  }

  runCommand('npm', ['run', 'build:mobile'], effective)

  if (!distMobileExists()) {
    throw new Error(`[xcode-mobile-bundle] Expected ${distMobile} to exist after build:mobile.`)
  }

  publishBundle()
  console.log(`[xcode-mobile-bundle] copied ${distMobile} -> ${iosPublic}`)

  runCommand(process.execPath, ['scripts/patch-ios-config.mjs'], effective)

  if (effective.CONFIGURATION === 'Release') {
    const { config, configPath } = readConfig()
    const blocked = releaseLiveServerError(effective, config, configPath)
    if (blocked) throw new Error(blocked)
    runCommand(process.execPath, ['scripts/assert-no-capacitor-live-server.mjs'], effective)
  }
}

function main() {
  try {
    runXcodeMobileBundle()
  } catch (error) {
    console.error(error.message)
    process.exit(error.status ?? 1)
  }
}

if (import.meta.main) main()
