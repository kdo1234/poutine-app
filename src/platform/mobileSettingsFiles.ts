/**
 * The iPhone/iPad app settings files (settings/app-settings.json, settings/session-state.json in
 * the app's own folder): how one is read, and what a damaged one becomes (ST3, the desktop's
 * electron/appSettingsFile.ts). A damaged file (not JSON, or not an object) is kept aside as
 * `<name>.damaged-<time>.json` beside it and replaced by an empty one, so the next write cannot
 * drop it silently; when either write fails the file is blocked: nothing is written to it this
 * session. A file that cannot be read reads as empty (it is not there yet).
 */
import type { AppSettingsRecovery } from '../domain/appSettingsRecovery'
import { isRecord } from '../domain/unknownText'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { nowDate } from '../domain/dateKeys'

export type MobileSettingsFileIo = {
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
}

export type MobileSettingsFileRead = { values: Record<string, unknown>; recovery: AppSettingsRecovery }

/** `settings/app-settings.json` → `settings/app-settings.damaged-2026-10-25T20-01-02-003Z.json`. */
function damagedSettingsCopyPath(path: string, now: Date): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return path.replace(/\.json$/u, '') + `.damaged-${stamp}.json`
}

export async function readMobileSettingsFile(path: string, io: MobileSettingsFileIo, now: () => Date = () => nowDate()): Promise<MobileSettingsFileRead> {
  let content: string
  try {
    content = await io.read(path)
  } catch {
    return { values: {}, recovery: { state: 'none' } }
  }
  try {
    const parsed = JSON.parse(content) as unknown
    if (isRecord(parsed)) return { values: parsed, recovery: { state: 'none' } }
  } catch {
    // best-effort: damaged: kept aside below.
  }
  const keptAs = damagedSettingsCopyPath(path, now())
  try {
    await io.write(keptAs, content)
    await io.write(path, '{}\n')
  } catch (error) {
    return { values: {}, recovery: { state: 'blocked', file: pathBaseName(path), reason: `${pathBaseName(path)} is damaged and could not be kept aside: ${plainErrorCause(error)}` } }
  }
  return { values: {}, recovery: { state: 'started_empty', file: pathBaseName(path), keptAs: pathBaseName(keptAs) } }
}

/** The launch's recovery of several files: the first one that was not read as it was. */
export function firstSettingsRecovery(...recoveries: AppSettingsRecovery[]): AppSettingsRecovery {
  return recoveries.find((recovery) => recovery.state !== 'none') ?? { state: 'none' }
}
