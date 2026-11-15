import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Files `scripts/learn-vendor-pyodide.mjs` leaves in public/pyodide/ (the only network step in the
// mobile build). Offline builds need all of them already on disk; the numpy wheel's name comes
// from the lock file.
const coreFiles = ['pyodide.mjs', 'pyodide.js', 'pyodide.asm.wasm', 'pyodide.asm.mjs', 'python_stdlib.zip', 'pyodide-lock.json']

/** Returns the missing cached vendor files (repo-relative), empty when the cache is complete. */
export function missingPyodideCache(root) {
  const dir = join(root, 'public', 'pyodide')
  const missing = coreFiles.filter((name) => !existsSync(join(dir, name))).map((name) => `public/pyodide/${name}`)
  const lock = join(dir, 'pyodide-lock.json')
  if (existsSync(lock)) {
    try {
      const wheel = JSON.parse(readFileSync(lock, 'utf8')).packages?.numpy?.file_name
      if (wheel && !existsSync(join(dir, wheel))) missing.push(`public/pyodide/${wheel}`)
    } catch {
      missing.push('public/pyodide/pyodide-lock.json (unreadable)')
    }
  }
  return missing
}

/** Throws a message naming the missing cache and how to fill it. */
export function assertOfflineVendorCache(root) {
  const missing = missingPyodideCache(root)
  if (missing.length === 0) return
  throw new Error(
    `offline build needs the cached Pyodide vendor files, missing: ${missing.join(', ')}. ` +
      'Run `npm run learn:vendor` once with network access (or build without --offline).',
  )
}

/** xcodebuild flags that stop Swift package resolution from touching the network. `derivedDataPath` may be absolute. */
export function offlinePackageArgs(root, derivedDataPath) {
  return existsSync(join(resolve(root, derivedDataPath), 'SourcePackages'))
    ? ['-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile', '-skipPackageUpdates']
    : []
}

/** The simulator build check's DerivedData folder in a checkout (its SourcePackages seed a cold one). */
export const simulatorDerivedDataPath = 'ios/App/DerivedData/simulator-build-check'

/**
 * Copy-on-write clones (`cp -c`) that fill a checkout's missing offline caches from another
 * checkout (`vendorRoot`, the main worktree): its complete public/pyodide/, and its simulator
 * SourcePackages when `derivedDataPath` has none yet. The commit hook's snapshot worktree is
 * cleaned of ignored files before every gate, so it never has them. Nothing is replaced.
 */
export function vendorCachePrepCommands({ root, derivedDataPath, vendorRoot, exists = existsSync }) {
  if (!vendorRoot || resolve(vendorRoot) === resolve(root)) return []
  const commands = []
  const pyodide = join(root, 'public', 'pyodide')
  if (!exists(pyodide) && missingPyodideCache(vendorRoot).length === 0) {
    commands.push(['cp', ['-c', '-R', join(vendorRoot, 'public', 'pyodide'), pyodide]])
  }
  const derived = resolve(root, derivedDataPath)
  const sourcePackages = join(vendorRoot, simulatorDerivedDataPath, 'SourcePackages')
  if (!exists(join(derived, 'SourcePackages')) && exists(sourcePackages)) {
    commands.push(['mkdir', ['-p', derived]], ['cp', ['-c', '-R', sourcePackages, join(derived, 'SourcePackages')]])
  }
  return commands
}
