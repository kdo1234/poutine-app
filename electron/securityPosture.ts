import type { SecurityPostureResult as IpcSecurityPostureResult } from '../src/platform/hostIntegrationTypes'
import type { CommandResult } from './commandRunner'
import { featureOwner } from './platform/owner'
import { windowsFileVaultProbe } from './platform/win32/fileVault'
import { linuxFileVaultProbe } from './platform/linux/fileVault'

export type FileVaultState = 'on' | 'off' | 'unknown'

export type VaultVolumeInfo = {
  known: boolean
  encrypted?: boolean
  internal?: boolean
  volumeName?: string
}

/** The successful IPC result shape is owned by src/platform/hostIntegrationTypes.ts; main never sends the `ok: false` branch. */
export type SecurityPostureResult = Extract<IpcSecurityPostureResult, { ok: true }>

export type SecurityPostureDeps = {
  platform: NodeJS.Platform
  runCommand(command: string, args: string[], options?: { allowFailure?: boolean; timeoutMs?: number }): Promise<CommandResult>
  currentVaultPath(): Promise<string>
}

/**
 * Parse `fdesetup status` output. Known shapes:
 *   "FileVault is On."
 *   "FileVault is Off."
 *   "FileVault is Off, but will be enabled after the next restart."
 *   "FileVault is On.\nEncryption in progress: Percent completed = 12"
 *   "FileVault is On.\nDecryption in progress: ..."
 * A decryption-in-progress volume is treated as 'off' (it is on its way to
 * being unencrypted); encryption-in-progress is treated as 'on'.
 */
export function parseFdesetupStatus(output: string): { state: FileVaultState; detail: string } {
  const text = output.trim()
  if (!text) return { state: 'unknown', detail: '' }
  const firstLine = text.split(/\r?\n/u, 1)[0]?.trim() ?? ''
  const lower = text.toLowerCase()
  if (/^filevault\s+is\s+on\b/iu.test(firstLine)) {
    if (lower.includes('decryption in progress')) return { state: 'off', detail: text }
    return { state: 'on', detail: text }
  }
  if (/^filevault\s+is\s+off\b/iu.test(firstLine)) {
    if (lower.includes('will be enabled')) return { state: 'on', detail: text }
    return { state: 'off', detail: text }
  }
  return { state: 'unknown', detail: text }
}

/**
 * Parse `diskutil info <path>` output for the fields we care about.
 * Best-effort: unknown or missing fields simply stay undefined. Field names
 * vary across macOS releases, so both the modern and older spellings are
 * checked ("Encrypted", "FileVault", "Device Location", "Internal").
 */
export function parseDiskutilInfo(output: string): VaultVolumeInfo {
  const fields = new Map<string, string>()
  for (const line of output.split(/\r?\n/u)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (key && value && !fields.has(key)) fields.set(key, value)
  }
  if (fields.size === 0) return { known: false }

  const yesNo = (value: string | undefined): boolean | undefined => {
    if (!value) return undefined
    const head = value.split(/\s/u, 1)[0]?.toLowerCase()
    if (head === 'yes') return true
    if (head === 'no') return false
    return undefined
  }

  const encrypted = yesNo(fields.get('encrypted')) ?? yesNo(fields.get('filevault'))
  const location = fields.get('device location')?.toLowerCase()
  const internal = location
    ? (location.includes('internal') ? true : location.includes('external') ? false : undefined)
    : yesNo(fields.get('internal'))
  const volumeName = fields.get('volume name')

  if (encrypted === undefined && internal === undefined && !volumeName) return { known: false }
  return { known: true, encrypted, internal, volumeName }
}

/**
 * Read-only security posture probe for the settings Security section.
 * On macOS it runs `fdesetup status` (never mutates FileVault state) and a
 * best-effort `diskutil info` on the current vault path. On Windows the
 * BitLocker owner runs a read-only status query. On Linux the LUKS owner
 * runs a read-only status query. Anywhere else it reports 'unknown' without
 * running anything.
 */
export function createSecurityPostureProbe(deps: SecurityPostureDeps) {
  async function probeSecurityPosture(): Promise<SecurityPostureResult> {
    // best-effort: no current vault path, the probe still answers
    const vaultPath = await deps.currentVaultPath().catch(() => '')
    if (deps.platform !== 'darwin') {
      const probe = featureOwner(deps.platform, { win32: windowsFileVaultProbe, linux: linuxFileVaultProbe })
      if (!probe) return { ok: true, platform: deps.platform, fileVault: 'unknown', fileVaultDetail: '', vaultPath, vaultVolume: { known: false } }
      return probe(deps, vaultPath)
    }
    let fileVault: FileVaultState = 'unknown'
    let fileVaultDetail = ''
    try {
      const result = await deps.runCommand('fdesetup', ['status'], { allowFailure: true })
      if (result.code === 0) {
        const parsed = parseFdesetupStatus(result.stdout)
        fileVault = parsed.state
        fileVaultDetail = parsed.detail
      }
    } catch {
      // best-effort: a FileVault probe that fails leaves the state unknown
    }
    let vaultVolume: VaultVolumeInfo = { known: false }
    if (vaultPath) {
      try {
        const result = await deps.runCommand('diskutil', ['info', vaultPath], { allowFailure: true })
        if (result.code === 0) vaultVolume = parseDiskutilInfo(result.stdout)
      } catch {
        // best-effort: a volume probe that fails leaves the volume unknown
      }
    }
    return { ok: true, platform: deps.platform, fileVault, fileVaultDetail, vaultPath, vaultVolume }
  }

  return { probeSecurityPosture }
}
