import { pathToFileURL } from 'node:url'
import { hostPlatform } from '../electron/platform/host.ts'
import { runWithTimeout } from './lib/runWithTimeout.mjs'

/** Allowlisted install scripts. fsevents is the macOS file watcher and is not rebuilt elsewhere. */
export function depsRebuildPackages(platform = hostPlatform()) {
  const packages = ['esbuild', 'koffi']
  if (platform === 'darwin') packages.push('fsevents')
  return packages
}

function npmBin() {
  return hostPlatform() === 'win32' ? 'npm.cmd' : 'npm'
}

async function rebuildDeps() {
  const packages = depsRebuildPackages()
  // runWithTimeout owns the child. groupLeader starts npm.cmd through the shell on Windows.
  const rebuild = await runWithTimeout(npmBin(), ['rebuild', '--ignore-scripts=false', ...packages], {
    timeoutMs: Infinity,
    stdio: 'inherit',
  })
  if ((rebuild.status ?? 1) !== 0) process.exit(rebuild.status ?? 1)
  // A separate process so electronDistInstall.cjs is the main module and may patch install.js.
  const install = await runWithTimeout(process.execPath, ['electron/electronDistInstall.cjs'], {
    timeoutMs: Infinity,
    stdio: 'inherit',
  })
  process.exit(install.status ?? 1)
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) await rebuildDeps()
