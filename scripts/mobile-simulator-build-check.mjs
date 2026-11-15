#!/usr/bin/env node
// `--offline`: no network (cached Pyodide, resolved SourcePackages). `--derived-data <dir>`: the
// DerivedData folder (the commit gate keeps a persistent one in its cache). `--vendor-cache-root
// <checkout>`: fill missing offline caches from that checkout first (the gate passes the main one).
// `--ui-tests`: after the build, compile (never run) the UI-test targets with `xcodebuild
// build-for-testing`, in the same DerivedData; the gate passes it when UI-test or app sources changed.
import { runMobileBuildCheck } from './lib/mobile-build-check-runner.mjs'
import { simulatorDerivedDataPath } from './lib/offline-vendor-check.mjs'

function option(name) {
  const at = process.argv.indexOf(name)
  if (at === -1) return null
  const value = process.argv[at + 1]
  if (!value || value.startsWith('--')) {
    console.error(`mobile-simulator-build-check: ${name} needs a path`)
    process.exit(64)
  }
  return value
}

await runMobileBuildCheck({
  destination: 'generic/platform=iOS Simulator',
  derivedDataPath: option('--derived-data') ?? simulatorDerivedDataPath,
  offline: process.argv.includes('--offline'),
  vendorCacheRoot: option('--vendor-cache-root'),
  uiTests: process.argv.includes('--ui-tests'),
})
