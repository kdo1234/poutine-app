import { basename } from 'node:path'
import type { CommandResult } from '../../commandRunner'
import type { SecurityPostureResult as IpcSecurityPostureResult } from '../../../src/platform/hostIntegrationTypes'

type Posture = Extract<IpcSecurityPostureResult, { ok: true }>
type FileVaultState = Posture['fileVault']

export type LinuxFileVaultCommand = (
  command: string,
  args: string[],
  options?: { allowFailure?: boolean },
) => Promise<CommandResult>

const notPermitted = /access is denied|not permitted|requires elevation|permission denied|must be root/iu
const mapperName = /^[A-Za-z0-9._-]+$/u

/** The mapped device name from `findmnt`, or null when the volume is not a visible mapper. */
export function linuxMappedVolume(source: string): string | null {
  const trimmed = source.trim().split(/\s+/u)[0] ?? ''
  if (!trimmed.startsWith('/dev/mapper/')) return null
  const name = basename(trimmed)
  if (name === '.' || name === '..' || !mapperName.test(name)) return null
  return name
}

/** A failed or refused `cryptsetup status` is not a protection state. */
function luksQueryPermitted(result: Pick<CommandResult, 'code' | 'stdout' | 'stderr'>): boolean {
  if (result.code !== 0) return false
  return !notPermitted.test(`${result.stdout}\n${result.stderr}`)
}

/** Read-only cryptsetup status. An active LUKS mapping is on; inactive is off. */
export function parseCryptsetupStatus(output: string): { state: FileVaultState; detail: string } {
  const text = output.trim()
  if (!text) return { state: 'unknown', detail: '' }
  const type = /type:\s*([^\r\n]+)/iu.exec(text)?.[1]?.trim() ?? ''
  const luks = /luks/iu.test(type) || /luks/iu.test(text)
  if (/is active/iu.test(text) && luks) return { state: 'on', detail: text.split(/\r?\n/u, 1)[0] ?? text }
  if (/is inactive/iu.test(text)) return { state: 'off', detail: text.split(/\r?\n/u, 1)[0] ?? text }
  return { state: 'unknown', detail: '' }
}

/**
 * Read-only LUKS probe (`findmnt`, then `cryptsetup status` of that mapper).
 * Unknown when the volume is not visible or the query is not permitted.
 * This does not open, format, or unlock a device.
 */
export async function linuxFileVaultProbe(
  deps: { platform: NodeJS.Platform; runCommand: LinuxFileVaultCommand },
  vaultPath: string,
): Promise<Posture> {
  let fileVault: FileVaultState = 'unknown'
  let fileVaultDetail = ''
  let vaultVolume: Posture['vaultVolume'] = { known: false }
  try {
    const listed = await deps.runCommand('findmnt', ['-n', '-o', 'SOURCE', '-T', vaultPath], { allowFailure: true })
    const volume = listed.code === 0 ? linuxMappedVolume(listed.stdout) : null
    if (volume) {
      const result = await deps.runCommand('cryptsetup', ['status', volume], { allowFailure: true })
      if (luksQueryPermitted(result)) {
        const parsed = parseCryptsetupStatus(result.stdout)
        fileVault = parsed.state
        fileVaultDetail = parsed.detail
        if (parsed.state !== 'unknown') vaultVolume = { known: true, encrypted: parsed.state === 'on', volumeName: volume }
      }
    }
  } catch {
    // best-effort: a LUKS query that is not permitted leaves the state unknown
  }
  return { ok: true, platform: deps.platform, fileVault, fileVaultDetail, vaultPath, vaultVolume }
}
