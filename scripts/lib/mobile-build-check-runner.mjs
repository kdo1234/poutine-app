import { offlinePackageArgs, vendorCachePrepCommands } from './offline-vendor-check.mjs'
import { runOrExit, stepTimeoutsMs } from './runWithTimeout.mjs'

// Each step has a hard wall-clock limit (scripts/lib/runWithTimeout.mjs): a hung
// xcodebuild prints what was running and fails instead of stalling the run.
// `vendorCacheRoot` (the main checkout) fills a snapshot worktree's missing Pyodide cache and a cold
// DerivedData's SourcePackages with copy-on-write clones first (vendorCachePrepCommands).
export async function runMobileBuildCheck({ destination, derivedDataPath, offline = false, vendorCacheRoot = null, uiTests = false }) {
  for (const [command, args] of vendorCachePrepCommands({ root: process.cwd(), derivedDataPath, vendorRoot: vendorCacheRoot })) {
    console.log(`[vendor-cache] ${command} ${args.join(' ')}`)
    await runOrExit(command, args, { timeoutMs: stepTimeoutsMs.mobileSync, label: `${command} (vendor cache)` })
  }
  // Offline: mobile-build.mjs skips the network vendor step (needs the cached Pyodide files) and
  // xcodebuild stops resolving Swift packages when this DerivedData already holds SourcePackages.
  const syncEnv = offline ? { ...process.env, POUTINE_MOBILE_OFFLINE: '1' } : process.env
  await runOrExit('npm', ['run', 'mobile:sync'], { timeoutMs: stepTimeoutsMs.mobileSync, label: 'npm run mobile:sync', env: syncEnv })
  const packageArgs = offline ? offlinePackageArgs(process.cwd(), derivedDataPath) : []
  if (offline) console.log(packageArgs.length ? '[offline] SourcePackages present: package resolution off.' : '[offline] no SourcePackages in the DerivedData folder yet: package resolution stays on.')

  await runOrExit('xcodebuild', [
    '-project',
    'ios/App/App/App.xcodeproj',
    '-scheme',
    'App',
    '-configuration',
    'Debug',
    '-destination',
    destination,
    '-derivedDataPath',
    derivedDataPath,
    ...packageArgs,
    'build',
  ], {
    timeoutMs: stepTimeoutsMs.xcodebuildBuild,
    label: `xcodebuild build (${destination})`,
    env: {
      ...process.env,
      POUTINE_SKIP_XCODE_WEB_BUNDLE: '1',
    },
  })
  if (uiTests) {
    // Compile only: build-for-testing runs no test. Same DerivedData and package args as the build,
    // so the app's objects are reused and only the UI-test bundle compiles.
    await runOrExit('xcodebuild', [
      '-project',
      'ios/App/App/App.xcodeproj',
      '-scheme',
      'AppUITests',
      '-configuration',
      'Debug',
      '-destination',
      destination,
      '-derivedDataPath',
      derivedDataPath,
      ...packageArgs,
      'build-for-testing',
    ], {
      timeoutMs: stepTimeoutsMs.xcodebuildBuild,
      label: `xcodebuild build-for-testing AppUITests (${destination})`,
      env: { ...process.env, POUTINE_SKIP_XCODE_WEB_BUNDLE: '1' },
    })
  }
}
