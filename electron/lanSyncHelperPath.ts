import { join } from 'node:path'
import { launchSeam } from './devOnlyEnv'

/** Where the LAN sync helper binary is: the app bundle's Resources when packaged (never
 *  POUTINE_LAN_SYNC_HELPER, SC1), else POUTINE_LAN_SYNC_HELPER or the repo's Swift build
 *  (release, then debug). Decided by
 *  `app.isPackaged`, like the speech and sandbox helpers — not by the dev server, so
 *  unpackaged runs without one (`npm run dev:temp`, the e2e harness) find it too. */
export function resolveLanSyncHelperPath(options: {
  env: Record<string, string | undefined>
  isPackaged: boolean
  appPath: string
  resourcesPath: string
  /** Modification time of a file, or null when it does not exist. */
  mtimeMs: (path: string) => number | null
}) {
  if (options.isPackaged) return join(options.resourcesPath, 'PoutineLanSyncHelper')
  const helper = launchSeam(options.env, 'POUTINE_LAN_SYNC_HELPER')
  if (helper) return helper
  const buildDir = join(options.appPath, 'mac/BluetoothSyncHelper/.build')
  const releasePath = join(buildDir, 'release/PoutineLanSyncHelper')
  const debugPath = join(buildDir, 'debug/PoutineLanSyncHelper')
  const releaseTime = options.mtimeMs(releasePath)
  const debugTime = options.mtimeMs(debugPath)
  if (releaseTime !== null && (debugTime === null || releaseTime >= debugTime)) return releasePath
  return debugPath
}

/** Environment for the helper process. A temporary profile (POUTINE_PROFILE_DIR: dev:temp,
 *  the e2e harness) keeps its LAN identity keys and pairing trust store as files in its
 *  own userData (the helper's POUTINE_HELPER_TEST_TRUST_DIR), never in the login Keychain
 *  items the real app uses — otherwise a throwaway run would advertise as, and pair as,
 *  the user's real Mac. The real profile never gets one (Keychain). */
export function lanSyncHelperEnv(options: { env: NodeJS.ProcessEnv; isTemporaryProfile: boolean; userData: string }): NodeJS.ProcessEnv {
  if (!options.isTemporaryProfile) {
    // The real profile always uses the Keychain: a file trust store named by the launch
    // environment could hold a pre-seeded "paired" device (SC1).
    const realProfileEnv = { ...options.env }
    Reflect.deleteProperty(realProfileEnv, 'POUTINE_HELPER_TEST_TRUST_DIR')
    return realProfileEnv
  }
  if (launchSeam(options.env, 'POUTINE_HELPER_TEST_TRUST_DIR')) return options.env
  return { ...options.env, POUTINE_HELPER_TEST_TRUST_DIR: join(options.userData, 'lan-sync-identity') }
}

/** How the helper is launched: its identity and launch repo as arguments (each only when
 *  set), piped stdio for the JSON line protocol, and the profile's environment
 *  (`lanSyncHelperEnv`) plus POUTINE_APP_VERSION when known: the helper is a bare CLI with no
 *  bundle version, and the vault-format sync gate compares a vault's minAppVersion with it (Y1). */
export function lanSyncHelperSpawn(options: {
  deviceId: string
  deviceName: string
  launchRepo: string | null | undefined
  env: NodeJS.ProcessEnv
  isTemporaryProfile: boolean
  userData: string
  appVersion?: string
}): { args: string[]; options: { stdio: ['pipe', 'pipe', 'pipe']; env: NodeJS.ProcessEnv } } {
  const args: string[] = []
  if (options.deviceId) args.push('--device-id', options.deviceId)
  if (options.deviceName) args.push('--device-name', options.deviceName)
  if (options.launchRepo) args.push('--repo-path', options.launchRepo)
  return {
    args,
    options: {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...lanSyncHelperEnv({ env: options.env, isTemporaryProfile: options.isTemporaryProfile, userData: options.userData }),
        ...(options.appVersion ? { POUTINE_APP_VERSION: options.appVersion } : {}),
      },
    },
  }
}
