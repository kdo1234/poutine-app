import { spawnSync } from 'node:child_process'
import { hostPlatform } from './host.ts'
import { withTelemetryOff } from '../telemetryOffEnv.ts'

/**
 * Clones `sources` into `destDir` with the system `cp -c` (clonefile(2): a clone appears whole or
 * not at all). macOS only: Node's own clone flags do not clone there. On any other platform it returns a named reason without starting a process. Returns the failure text,
 * or null when every source was cloned. Plain node loads this file, so it imports only the telemetry-off environment builder.
 */
export function cloneFilesWithCp(sources: readonly string[], destDir: string): string | null {
  if (hostPlatform() !== 'darwin') return 'cp -c clones files on macOS only'
  const result = spawnSync('/bin/cp', ['-c', ...sources, `${destDir}/`], { encoding: 'utf8', env: withTelemetryOff(process.env), shell: false, windowsHide: true })
  if (result.status === 0) return null
  return result.stderr || result.error?.message || `cp exited with status ${String(result.status)}`
}
