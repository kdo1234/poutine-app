import { spawnSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { assertOfflineVendorCache } from './lib/offline-vendor-check.mjs'
import { readCommitBuiltAt, writeVersionXcconfig } from './lib/versionSource.mjs'

// An Xcode Release archive must ship prod. dev-bundled loads the invariant monitors.
export function mobileViteBuildMode(env = process.env) {
  if (env.CONFIGURATION === 'Release') return 'prod'
  return env.VITE_POUTINE_BUILD_MODE
    || (env.POUTINE_MOBILE_ENV === 'prod' ? 'prod' : 'dev-bundled')
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: options.stdio ?? 'inherit',
    encoding: 'utf8',
    shell: false,
    ...options,
  })
  if (result.status !== 0) {
    if (options.stdio === 'pipe' && result.stderr) process.stderr.write(result.stderr)
    process.exit(result.status ?? 1)
  }
  return result.stdout?.trim() ?? ''
}

function gitValue(args) {
  const result = spawnSync(gitBin, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    shell: false,
  })
  return result.status === 0 ? result.stdout.trim() : ''
}

function main() {
  writeVersionXcconfig(process.cwd())
  const gitSha = process.env.VITE_POUTINE_GIT_SHA || gitValue(['rev-parse', 'HEAD'])
  const gitBranch = process.env.VITE_POUTINE_GIT_BRANCH || gitValue(['branch', '--show-current']) || gitValue(['rev-parse', '--abbrev-ref', 'HEAD'])
  const dirty = gitValue(['status', '--porcelain'])
  const buildMode = mobileViteBuildMode()

  const env = {
    ...process.env,
    VITE_POUTINE_BUILD_MODE: buildMode,
    VITE_POUTINE_GIT_SHA: gitSha ? `${gitSha}${dirty ? '-dirty' : ''}` : '',
    VITE_POUTINE_GIT_BRANCH: gitBranch,
    VITE_POUTINE_BUILT_AT: process.env.VITE_POUTINE_BUILT_AT || readCommitBuiltAt(process.cwd()),
  }

  // Single staging step (design doc §4/§9, S12a): vendors Pyodide (idempotent
  // — skips files already on disk) and stages the Learn python/model/data
  // files + manifest.json into public/learn/, so `vite build`'s default
  // `public/` copy carries pyodide/ and learn/ straight into dist/mobile/.
  // `--offline` (or POUTINE_MOBILE_OFFLINE=1, which `npm run mobile:simulator:build:check -- --offline`
  // sets) skips that network vendor step and requires its cached output (public/pyodide/) on disk.
  if (process.argv.includes('--offline') || process.env.POUTINE_MOBILE_OFFLINE === '1') {
    try {
      assertOfflineVendorCache(process.cwd())
    } catch (error) {
      console.error(`mobile-build: ${error.message}`)
      process.exit(1)
    }
    console.log('[mobile-build] offline: skipping the Pyodide vendor step (cached files present).')
  } else {
    run(process.execPath, ['scripts/learn-vendor-pyodide.mjs'], { env })
  }
  run(process.execPath, ['scripts/learn-pack-build.mjs'], { env })
  // THIRD_PARTY_NOTICES.txt rides the same `public/` copy (Settings -> Acknowledgements reads it).
  run(process.execPath, ['--import', './scripts/lib/tsImportHooks.mjs', 'scripts/generate-third-party-notices.mjs'], { env })
  // Listening audio (public/learn-audio/, rendered by `npm run learn:audio:build`, gitignored) rides
  // the same `public/` copy. Missing files only warn: those units use the system voice.
  run(process.execPath, ['scripts/learn-audio-build.mjs', '--report-missing'], { env })

  run('npx', ['tsc', '-b'], { env })
  run('npx', ['vite', 'build', '--config', 'vite.mobile.config.ts', '--emptyOutDir'], { env })
}

if (import.meta.main) main()
