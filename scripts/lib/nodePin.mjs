/**
 * The pinned node (NODE-PIN): the one node the gates, hooks and dev tools run. Its version is the
 * repo's .node-version (the node Electron bundles) and it lives at
 * ${POUTINE_NODE_HOME:-~/.local/share/poutine-node}/<version>/bin/node, outside Homebrew.
 * On Windows the zip unpacks node.exe in that version directory. scripts/dev/node-pin.sh
 * (and scripts/dev/node_pin.py on Windows) installs it and resolves the same path.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hostPlatform } from '../../electron/platform/host.ts'

const repoRoot = resolve(import.meta.dirname, '../..')

export const nodePinInstall = 'scripts/dev/node-pin.sh'

/** The exact version in `<repo>/.node-version`, e.g. "24.22.0". */
export function pinnedNodeVersion(repo = repoRoot) {
  return readFileSync(join(repo, '.node-version'), 'utf8').trim()
}

/** The pinned node path (installed or not): bin/node, or node.exe from the Windows zip. */
export function pinnedNodePath(repo = repoRoot, env = process.env) {
  const home = env.POUTINE_NODE_HOME || join(homedir(), '.local/share/poutine-node')
  const dest = join(home, pinnedNodeVersion(repo))
  return join(dest, hostPlatform() === 'win32' ? 'node.exe' : 'bin/node')
}

/** What is wrong with running on `execPath` at `version` instead of the pinned node; [] when it is the pinned node. */
export function nodePinProblems({ repo = repoRoot, env = process.env, execPath = process.execPath, version = process.version } = {}) {
  const want = pinnedNodeVersion(repo)
  const pinned = pinnedNodePath(repo, env)
  if (!existsSync(pinned)) return [`the pinned node ${want} is not installed at ${pinned}`]
  if (version === `v${want}` && execPath === pinned) return []
  return [`this is node ${version} at ${execPath}; the gate runs only on the pinned node ${want} at ${pinned}`]
}

/** The fix line for nodePinProblems: install the pinned node if needed, then run `command`, an npm script that runs it. */
export function nodePinFix(command) {
  return `run \`${nodePinInstall}\` (it installs the pinned node when it is missing), then \`${command}\`: package.json runs the gate on the pinned node (\`${nodePinInstall} --run\`)`
}
