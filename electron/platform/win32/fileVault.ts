import type { CommandResult } from '../../commandRunner'
import type { SecurityPostureResult as IpcSecurityPostureResult } from '../../../src/platform/hostIntegrationTypes'

type Posture = Extract<IpcSecurityPostureResult, { ok: true }>
type FileVaultState = Posture['fileVault']

export type WindowsFileVaultCommand = (
  command: string,
  args: string[],
  options?: { allowFailure?: boolean; timeoutMs?: number },
) => Promise<CommandResult>

const notPermitted = /access is denied|not permitted|requires elevation|elevation required|0x80070005/iu

/**
 * `manage-bde -status` on a machine that will not answer (a non-admin token is denied)
 * takes about five seconds to say so. Opening Settings must not wait that out. A query
 * that is actually going to answer does it well inside this.
 */
export const bitLockerQueryTimeoutMs = 1_500

/** The vault's drive, or null when the path does not name one. The rest of the path is not a query argument. */
export function windowsBitLockerVolume(vaultPath: string): string | null {
  const match = /^([A-Za-z]:)[\\/]/u.exec(vaultPath)
  return match?.[1] ?? null
}

/** A failed or refused `manage-bde -status` is not a protection state. */
function bitLockerQueryPermitted(result: Pick<CommandResult, 'code' | 'stdout' | 'stderr'>): boolean {
  if (result.code !== 0) return false
  return !notPermitted.test(`${result.stdout}\n${result.stderr}`)
}

/** Read-only BitLocker status text. Protection On is on; Protection Off is off. */
export function parseBitLockerStatus(output: string): { state: FileVaultState; detail: string } {
  const protection = /Protection Status:\s*([^\r\n]+)/iu.exec(output)
  const line = protection?.[1]?.trim() ?? ''
  if (/^protection on\b/iu.test(line)) return { state: 'on', detail: `Protection Status: ${line}` }
  if (/^protection off\b/iu.test(line)) return { state: 'off', detail: `Protection Status: ${line}` }
  return { state: 'unknown', detail: '' }
}

/**
 * Read-only BitLocker query (`manage-bde -status` only). Unknown when the query is not
 * permitted. This does not elevate and it does not run a PowerShell script.
 */
export async function windowsFileVaultProbe(
  deps: { platform: NodeJS.Platform; runCommand: WindowsFileVaultCommand },
  vaultPath: string,
): Promise<Posture> {
  let fileVault: FileVaultState = 'unknown'
  let fileVaultDetail = ''
  let vaultVolume: Posture['vaultVolume'] = { known: false }
  try {
    const volume = windowsBitLockerVolume(vaultPath)
    const result = await deps.runCommand('manage-bde', volume ? ['-status', volume] : ['-status'], { allowFailure: true, timeoutMs: bitLockerQueryTimeoutMs })
    if (bitLockerQueryPermitted(result)) {
      const parsed = parseBitLockerStatus(result.stdout)
      fileVault = parsed.state
      fileVaultDetail = parsed.detail
      if (parsed.state !== 'unknown') vaultVolume = { known: true, encrypted: parsed.state === 'on', volumeName: volume ?? undefined }
    }
  } catch {
    // best-effort: a BitLocker query that is not permitted leaves the state unknown
  }
  return { ok: true, platform: deps.platform, fileVault, fileVaultDetail, vaultPath, vaultVolume }
}
