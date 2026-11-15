import { existsSync } from 'node:fs'
import { runCommand } from './commandRunner'

export type DeviceIdentityPorts = {
  /** Current settings' `bluetoothDeviceIdentity`, or undefined. */
  readIdentity: () => { deviceId?: unknown; deviceName?: unknown } | undefined
  /** Writes only `bluetoothDeviceIdentity`, merged, through main's own settings writer. */
  writeDeviceId: (deviceId: string) => void
  /** The helper's copy; null when absent, unavailable or past 3 s. */
  loadLastingId: () => Promise<string | null>
  saveLastingId: (id: string) => Promise<void>
  newId: () => string
  /**
   * Has this Mac set up LAN sync (electron/lanSyncSetUp.ts)? Until it has, the lasting copy is
   * never read or written: the helper's copy lives in the login Keychain (KEYCHAIN-LAZY).
   */
  syncSetUp: () => boolean
  /** The lasting copy is a second copy of an id that settings hold: a failure to read or write it is logged, never fatal. */
  reportCopyProblem: (action: 'load' | 'save', error: unknown) => void
}

function storedId(ports: DeviceIdentityPorts): string {
  const id = ports.readIdentity()?.deviceId
  return typeof id === 'string' ? id.trim() : ''
}

/** Writes the helper's lasting copy of `id`; a failure is reported, never thrown. Sync set-up calls it too. */
export async function keepLastingDeviceId(ports: Pick<DeviceIdentityPorts, 'saveLastingId' | 'reportCopyProblem'>, id: string) {
  try {
    await ports.saveLastingId(id)
  } catch (error) {
    ports.reportCopyProblem('save', error)
  }
}

async function loadCopy(ports: DeviceIdentityPorts): Promise<string> {
  try {
    return (await ports.loadLastingId())?.trim() ?? ''
  } catch (error) {
    ports.reportCopyProblem('load', error)
    return ''
  }
}

/**
 * Before any window: read, else the lasting copy, else mint. Never two ids (STORE-3). The lasting
 * copy is the helper's Keychain item, so a Mac that has not set up sync neither reads nor writes it:
 * its id is the settings one, or a fresh one.
 */
export async function ensureDeviceIdentity(ports: DeviceIdentityPorts): Promise<string> {
  const setUp = ports.syncSetUp()
  const existing = storedId(ports)
  const id = existing || (setUp ? await loadCopy(ports) : '') || ports.newId()
  if (!existing) ports.writeDeviceId(id)
  if (setUp) await keepLastingDeviceId(ports, id)
  return id
}

/** The helper's lasting copy of the id: one-shot runs of the LAN sync helper, past 3 s or with no binary it is absent. */
export function helperLastingIdPorts(options: { helperPath: () => string; env: () => NodeJS.ProcessEnv }): Pick<DeviceIdentityPorts, 'loadLastingId' | 'saveLastingId'> {
  const run = async (args: string[]) => {
    const path = options.helperPath()
    if (!existsSync(path)) throw new Error('The LAN sync helper is not installed.')
    const env = Object.fromEntries(Object.entries(options.env()).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    const result = await runCommand(path, args, { env, timeoutMs: 3000 })
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'The LAN sync helper did not answer.')
    return result.stdout
  }
  return {
    // A missing binary or a timeout is "no copy"; `ensureDeviceIdentity` reports the rejection.
    loadLastingId: async () => (await run(['--device-id-load'])).trim() || null,
    saveLastingId: async (id) => { await run(['--device-id-save', id]) },
  }
}
