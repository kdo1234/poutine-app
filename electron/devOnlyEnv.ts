import { isStrictLoopbackHostname } from '../src/domain/loopbackUrl'

/**
 * The one owner of the dev and test seams read from the launch environment (SEC-1; V3, SC1,
 * ST9, N14). Any local process can start the app with an environment it chooses
 * (`open -a Poutine --env ...`, launchctl), so a packaged build honours none of them, with no
 * override: main calls `applyPackagedEnvPolicy` before anything else, which deletes every seam
 * (`ELECTRON_RENDERER_URL` and every `POUTINE_*` name) from process.env, so neither main nor a
 * child it starts can read one, and `devOnlyEnv` answers undefined in a packaged build.
 * An unpackaged build (`npm run dev`, dev:temp, the Electron e2e harness) reads them.
 */

const devSeamNamePattern = /^(?:ELECTRON_RENDERER_URL|POUTINE_[A-Z0-9_]+)$/u

/** The seams main reads by name. Every other `POUTINE_*` name is dropped when packaged too. */
export const devSeamNames = [
  'ELECTRON_RENDERER_URL',
  'POUTINE_REMOTE_DEBUG_PORT',
  'POUTINE_OPEN_DEVTOOLS',
  'POUTINE_SANDBOX_DIR',
  'POUTINE_SANDBOX_HELPER',
  'POUTINE_SPEECH_HELPER',
  'POUTINE_TRANSCRIBE_COMMAND',
  'POUTINE_MAC_SHARE_INCOMING_DIR',
  'POUTINE_WINDOW_DISPLAY',
  'POUTINE_INDEX_READERS',
  'POUTINE_INDEX_WAL_FRAME_LIMIT',
  'POUTINE_TEST_QUIT_HANG_MS',
  'POUTINE_TEST_SLOW_VAULT_WRITE',
] as const

export type DevSeamName = (typeof devSeamNames)[number]

/** Fails closed: until main applies the policy, no seam is read. */
let packagedBuild = true

export function isDevSeamName(name: string) {
  return devSeamNamePattern.test(name)
}

/** Records whether this build is packaged and, when it is, deletes every seam from `env`. Returns the names it dropped. */
export function applyPackagedEnvPolicy(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): string[] {
  packagedBuild = isPackaged
  if (!isPackaged) return []
  const dropped = Object.keys(env).filter(isDevSeamName)
  for (const name of dropped) Reflect.deleteProperty(env, name)
  return dropped
}

/**
 * Chromium's own remote-debugging switches. No Electron fuse covers them (the inspector flags
 * have `enableNodeCliInspectArguments`), and any local launcher can pass them
 * (`open -a Poutine --args --remote-debugging-port=9222`), which would open a DevTools endpoint
 * that drives every window and reads the vault. A packaged build refuses a launch with any of them.
 */
export const chromiumDebugSwitchNames = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'remote-debugging-io-pipes',
  'remote-allow-origins',
] as const

/** The part of Electron's `app.commandLine` the debug-switch policy uses. */
export interface LaunchCommandLine {
  hasSwitch(name: string): boolean
  removeSwitch(name: string): void
}

/**
 * In a packaged build, removes every Chromium remote-debugging switch from the launch command
 * line and returns the names that were present (main then exits before ready, so no DevTools
 * endpoint opens). An unpackaged build keeps them and returns [].
 */
export function dropPackagedDebugSwitches(isPackaged: boolean, commandLine: LaunchCommandLine): string[] {
  if (!isPackaged) return []
  const present = chromiumDebugSwitchNames.filter((name) => commandLine.hasSwitch(name))
  for (const name of present) commandLine.removeSwitch(name)
  return present
}

/**
 * One read of a launch seam from the env object a module was handed (SC1, V3, ST9).
 * A name that is not `ELECTRON_RENDERER_URL` or `POUTINE_*` is undefined. Packaged builds
 * never see a seam: `applyPackagedEnvPolicy` deletes them from the environment first.
 */
export function launchSeam(env: { [name: string]: string | undefined }, name: string): string | undefined {
  if (!isDevSeamName(name)) return undefined
  const value = env[name]
  return typeof value === 'string' ? value : undefined
}

/** A seam's trimmed value, or undefined when unset, empty or the build is packaged. */
export function devOnlyEnv(name: DevSeamName): string | undefined {
  if (packagedBuild) return undefined
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

/**
 * A dev command seam's argv (N14): a JSON array of non-empty strings, such as
 * `["/Applications/My Tools/transcribe", "--model", "base"]`, or null for anything else. The value
 * is never split on spaces, so a path with a space stays one argument.
 */
export function devArgvFrom(value: string | undefined): string[] | null {
  if (!value) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    // best-effort: a dev value that is not JSON is unset
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  return parsed.every((arg): arg is string => typeof arg === 'string' && arg.length > 0) ? parsed : null
}

/** A dev renderer URL is only the Vite dev server: plain http on this device with an explicit port. */
export function devRendererUrlFrom(value: string | undefined): string | null {
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    // best-effort: a dev value that is not a URL is unset
    return null
  }
  if (url.protocol !== 'http:' || !url.port || !isStrictLoopbackHostname(url.hostname)) return null
  return url.toString()
}

/** The Vite dev server URL the renderer loads from, or null (always null when packaged). */
export function devRendererUrl(): string | null {
  return devRendererUrlFrom(devOnlyEnv('ELECTRON_RENDERER_URL'))
}
