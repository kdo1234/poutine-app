import { settingFromRaw } from '../domain/settings/readSetting'
import { nowMs } from '../domain/dateKeys'

export const GIT_BACKUP_REMINDER_DAYS = 5
export const GIT_BACKUP_REMINDER_HOURS = GIT_BACKUP_REMINDER_DAYS * 24
export const GIT_BACKUP_SNOOZE_MS = GIT_BACKUP_REMINDER_HOURS * 60 * 60 * 1000
export const GIT_BACKUP_SNOOZE_SETTINGS_KEY = 'gitBackupSnoozedUntil'

export function normalizeGitBackupSnoozedUntil(value: unknown): number | null {
  return settingFromRaw('gitBackupSnoozedUntil', value)
}

export function isGitBackupSnoozedUntilActive(snoozedUntil: number | null, now = nowMs()): boolean {
  return snoozedUntil !== null && now < snoozedUntil
}

/** Brand-new vaults have nothing worth nagging about yet. */
export const GIT_BACKUP_NEW_VAULT_GRACE_DAYS = 7
const GIT_BACKUP_NEW_VAULT_GRACE_MS = GIT_BACKUP_NEW_VAULT_GRACE_DAYS * 24 * 60 * 60 * 1000

/**
 * The backup reminder stays quiet while the user is onboarding (no current
 * user yet) and for vaults younger than the grace period. An unknown or
 * unparseable creation time does not count as "new".
 */
export function shouldSuppressGitBackupReminder(input: { now?: number; vaultCreatedAt?: string; onboardingActive: boolean }): boolean {
  if (input.onboardingActive) return true
  const createdAt = input.vaultCreatedAt ? Date.parse(input.vaultCreatedAt) : Number.NaN
  if (!Number.isFinite(createdAt)) return false
  return (input.now ?? nowMs()) - createdAt < GIT_BACKUP_NEW_VAULT_GRACE_MS
}

/** The reminder dialog's lead sentence; the window is the same constant the status check uses. */
export function gitBackupReminderBody(days = GIT_BACKUP_REMINDER_DAYS): string {
  return `You made changes in the last ${days} days that are not in a backup yet. A backup is a single file with your vault and its full history, so you can restore it if this device is lost.`
}

/** The app-settings patch that snoozes the reminder for one cadence from `now`. */
export function gitBackupSnoozePatch(now = nowMs()): { until: number; settings: Record<string, number> } {
  const until = now + GIT_BACKUP_SNOOZE_MS
  return { until, settings: { [GIT_BACKUP_SNOOZE_SETTINGS_KEY]: until } }
}

export type GitBackupReminderDecision<Status> =
  | { kind: 'skip' }
  | { kind: 'clear' }
  | { kind: 'prompt'; status: Status }

/**
 * The dialog after one check. Suppression (a young vault or onboarding) clears a prompt
 * that is already up, and it also drops a status result that was in flight before
 * `createdAt` or the current user arrived. `pending` is a check that has not asked
 * native status yet. A missing `createdAt` is not suppression; the caller passes
 * `suppressed: false` and a needed backup still shows.
 */
export function nextGitBackupPrompt<Status>(input: {
  suppressed: boolean
  shown: Status | null
  decision: GitBackupReminderDecision<Status> | 'pending'
}): Status | null {
  if (input.suppressed) return null
  if (input.decision === 'pending' || input.decision.kind === 'skip') return input.shown
  if (input.decision.kind === 'clear') return null
  if (input.shown) return input.shown
  return input.decision.status
}

type GitBackupStatusLike = { ok: boolean; needsBackup?: boolean }

/**
 * One reminder check. Snoozed (cached or persisted, before or after the native status call) and
 * "no status checker in this build" skip; a failed status or one that needs no backup clears any
 * prompt; a status that needs a backup asks for the prompt. The caller owns the dialog.
 */
export async function decideGitBackupReminder<Status extends GitBackupStatusLike>(deps: {
  now?: () => number
  cachedSnoozedUntil: () => number | null
  setCachedSnoozedUntil: (until: number | null) => void
  readPersistedSnoozedUntil: () => Promise<number | null>
  checkStatus: ((options: { sinceHours: number }) => Promise<Status>) | undefined
}): Promise<GitBackupReminderDecision<Status & { ok: true }>> {
  const now = () => (deps.now ?? Date.now)()
  if (isGitBackupSnoozedUntilActive(deps.cachedSnoozedUntil(), now())) return { kind: 'skip' }
  const persisted = await deps.readPersistedSnoozedUntil()
  deps.setCachedSnoozedUntil(persisted)
  if (isGitBackupSnoozedUntilActive(persisted, now())) return { kind: 'skip' }
  if (!deps.checkStatus) return { kind: 'skip' }
  const result = await deps.checkStatus({ sinceHours: GIT_BACKUP_REMINDER_HOURS })
    .catch(() => ({ ok: false as const, needsBackup: false }) as unknown as Status)
  if (isGitBackupSnoozedUntilActive(deps.cachedSnoozedUntil(), now())) return { kind: 'skip' }
  const latest = await deps.readPersistedSnoozedUntil()
  deps.setCachedSnoozedUntil(latest)
  if (isGitBackupSnoozedUntilActive(latest, now())) return { kind: 'skip' }
  if (!result.ok || !result.needsBackup) return { kind: 'clear' }
  return { kind: 'prompt', status: result as Status & { ok: true } }
}
