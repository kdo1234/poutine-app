// The dev server settings every app Vite config shares (vite.config.ts, vite.mobile.config.ts,
// electron.vite.config.ts). Vite's defaults watch the whole repository and read every .html file in it
// to find dependencies. Here that is gigabytes of Swift and Xcode build output the page never loads: on
// Windows a cold page load took a minute and the dev server's own module loads timed out.

import { fileURLToPath } from 'node:url'
import { slashPath } from '../../src/domain/vaultPathIdentity.ts'

/** Repository folders the app never serves: native sources and builds, packaged output and test output. */
export const unservedFolders = ['swift', 'ios', 'mac', 'android', 'dist', 'out', 'release', 'test-results', 'playwright-report', 'sandbox/.venv', '.codex']

const repoRoot = slashPath(fileURLToPath(new URL('../..', import.meta.url))).replace(/\/$/u, '')

/** Watcher globs anchored at this repository, so a source folder with one of these names elsewhere is still watched. */
export const unservedWatchGlobs = unservedFolders.map((folder) => `${repoRoot}/${folder}/**`)

/** The one page the app serves; dependencies are found from it alone. */
export const devOptimizeEntries = ['index.html']
