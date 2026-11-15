import { join, resolve } from 'node:path'
import { launchSeam } from './devOnlyEnv'
import { readRawSetting } from '../src/domain/settings/readSetting'
import { normalizeAppSettingsWithVaultIdentity, vaultRecordForPath } from '../src/platform/vaultIdentity'
import { nowDate } from '../src/domain/dateKeys'

// Lets the desktop app run against a throwaway profile and vault (tests, audits,
// automation) without ever touching the real ~/Library/Application Support/Poutine.
//   POUTINE_PROFILE_DIR=/tmp/x  or  --profile /tmp/x   → userData, documents and logs live under it
//   POUTINE_VAULT=/tmp/v        or  --vault /tmp/v     → register, trust and open that vault on launch
// Unpackaged builds only: a packaged app ignores both (electron/devOnlyEnv.ts).

export type RuntimeProfile = { profileDir: string | null; vaultPath: string | null }

export type RuntimeProfilePaths = {
  userData: string
  documents: string | null
  logs: string | null
  isTemporary: boolean
}

function argValue(argv: readonly string[], flag: string): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === flag) return argv[index + 1]?.trim() || null
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1).trim() || null
  }
  return null
}

/**
 * A packaged build has neither (SC1): it always runs the real profile, and a vault is trusted
 * only through the chooser, never because the launch arguments named it.
 */
export function parseRuntimeProfile(env: Record<string, string | undefined>, argv: readonly string[], isPackaged: boolean): RuntimeProfile {
  if (isPackaged) return { profileDir: null, vaultPath: null }
  const profileDir = launchSeam(env, 'POUTINE_PROFILE_DIR')?.trim() || argValue(argv, '--profile')
  const vaultPath = launchSeam(env, 'POUTINE_VAULT')?.trim() || argValue(argv, '--vault')
  return {
    profileDir: profileDir ? resolve(profileDir) : null,
    vaultPath: vaultPath ? resolve(vaultPath) : null,
  }
}

export function runtimeProfilePaths(profile: RuntimeProfile, appDataPath: string): RuntimeProfilePaths {
  if (!profile.profileDir) {
    return { userData: join(appDataPath, 'Poutine'), documents: null, logs: null, isTemporary: false }
  }
  return {
    userData: join(profile.profileDir, 'userData'),
    documents: join(profile.profileDir, 'Documents'),
    logs: join(profile.profileDir, 'logs'),
    isTemporary: true,
  }
}

export function settingsWithStartupVault(settings: Record<string, unknown>, vaultPath: string, now = nowDate().toISOString()): Record<string, unknown> {
  const normalized = normalizeAppSettingsWithVaultIdentity(settings)
  const target = resolve(vaultPath)
  const pathRecord = vaultRecordForPath(target, now)
  // Relaunching with the same --vault must keep the durable id the vault was stamped
  // with on first open, not re-activate the path-derived id.
  const storedVaults = readRawSetting(settings, 'vaults')
  const rawVaults = (storedVaults && typeof storedVaults === 'object' ? storedVaults : {}) as Record<string, { id?: string; name?: string; path?: string }>
  const samePath = Object.entries(rawVaults)
    .filter(([, vault]) => typeof vault?.path === 'string' && resolve(vault.path) === target)
    .map(([id, vault]) => ({ ...pathRecord, ...vault, id: vault.id || id }))
  const existing = samePath.find((vault) => vault.id === readRawSetting(settings, 'lastActiveVaultId'))
    ?? [...samePath].reverse().find((vault) => vault.id !== pathRecord.id)
    ?? samePath[0]
  const record = existing ? { ...existing, lastOpenedAt: now } : pathRecord
  return {
    ...settings,
    vaults: { ...normalized.vaults, ...rawVaults, [record.id]: record },
    lastActiveVaultId: record.id,
  }
}
