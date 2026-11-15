import type { AppNoticeInput } from './appNotices'

/**
 * How the app settings files came through this launch (ST3), from main's settings owner
 * (electron/appSettingsFile.ts): read as they were, rebuilt from the `.previous` copy or started
 * empty after a damaged file (kept aside as `keptAs`), replaced by a fresh file after one with no
 * format key (kept aside as `keptAs`, S28), or blocked: not written this session.
 */
export type AppSettingsRecovery =
  | { state: 'none' }
  | { state: 'recovered_from_previous' | 'started_empty' | 'replaced_unformatted'; file: string; keptAs: string }
  | { state: 'blocked'; file: string; reason: string }

export const appSettingsRecoveryNoticeKey = 'app-settings-recovery'

/** The one notice (and Settings banner) for a recovery, or null when the files were read as they were. */
export function appSettingsRecoveryNotice(recovery: AppSettingsRecovery): AppNoticeInput | null {
  if (recovery.state === 'none') return null
  if (recovery.state === 'blocked') return appSettingsBlockedNotice(recovery.reason)
  const how = recovery.state === 'recovered_from_previous' ? 'restored from the previous copy' : 'reset to their defaults'
  const why = recovery.state === 'replaced_unformatted'
    ? `${recovery.file} has no format marker (an older Poutine build wrote it). The old copy`
    : `${recovery.file} was damaged. The damaged copy`
  return {
    key: appSettingsRecoveryNoticeKey,
    noticeClass: 'operation',
    title: 'Settings were reset',
    message: `Settings were ${how} because ${why} is kept as ${recovery.keptAs} in Poutine's settings folder.`,
    // It happened once, at launch: closing it resolves it (a blocked file stays a standing problem).
    oneOff: true,
  }
}

/** A settings write main refused: nothing set this session will be kept. */
export function appSettingsBlockedNotice(reason: string): AppNoticeInput {
  return {
    key: appSettingsRecoveryNoticeKey,
    noticeClass: 'operation',
    title: "Settings can't be saved this session",
    message: `Settings can't be saved this session, so changes are lost when Poutine quits. ${reason}`,
  }
}
