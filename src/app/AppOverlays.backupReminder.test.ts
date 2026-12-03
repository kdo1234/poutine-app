// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  GIT_BACKUP_REMINDER_DAYS,
  GIT_BACKUP_REMINDER_HOURS,
  GIT_BACKUP_SNOOZE_MS,
  GIT_BACKUP_SNOOZE_SETTINGS_KEY,
  GIT_BACKUP_NEW_VAULT_GRACE_DAYS,
  decideGitBackupReminder,
  gitBackupReminderBody,
  gitBackupSnoozePatch,
  isGitBackupSnoozedUntilActive,
  nextGitBackupPrompt,
  normalizeGitBackupSnoozedUntil,
  shouldSuppressGitBackupReminder,
} from './gitBackupReminderPolicy'

describe('git repo backup reminder cadence', () => {
  it('checks and snoozes backup reminders on a 5-day cadence', () => {
    expect(GIT_BACKUP_REMINDER_DAYS).toBe(5)
    expect(GIT_BACKUP_REMINDER_HOURS).toBe(120)
    expect(GIT_BACKUP_SNOOZE_MS).toBe(120 * 60 * 60 * 1000)
  })

  it('normalizes and honors the stored snooze window', () => {
    expect(GIT_BACKUP_SNOOZE_SETTINGS_KEY).toBe('gitBackupSnoozedUntil')
    expect(normalizeGitBackupSnoozedUntil('1000')).toBe(1000)
    expect(normalizeGitBackupSnoozedUntil(1000)).toBe(1000)
    expect(normalizeGitBackupSnoozedUntil('bad')).toBeNull()

    expect(isGitBackupSnoozedUntilActive(1000, 999)).toBe(true)
    expect(isGitBackupSnoozedUntilActive(1000, 1000)).toBe(false)
    expect(isGitBackupSnoozedUntilActive(1000, 1001)).toBe(false)
  })

  it('suppresses the reminder for young vaults and during onboarding', () => {
    const now = Date.parse('2026-09-25T12:00:00.000Z')
    const dayMs = 24 * 60 * 60 * 1000
    expect(GIT_BACKUP_NEW_VAULT_GRACE_DAYS).toBe(7)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: new Date(now - dayMs).toISOString(), onboardingActive: false })).toBe(true)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: new Date(now - 6 * dayMs).toISOString(), onboardingActive: false })).toBe(true)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: new Date(now - 8 * dayMs).toISOString(), onboardingActive: false })).toBe(false)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: '2026-01-01T00:00:00.000Z', onboardingActive: true })).toBe(true)
    // Unknown creation time is not treated as "new".
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: undefined, onboardingActive: false })).toBe(false)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: 'not a date', onboardingActive: false })).toBe(false)
  })

  it('clears a shown prompt when a young createdAt arrives, including a check already in flight', () => {
    const now = Date.parse('2026-11-17T12:00:00.000Z')
    const createdAt = '2026-11-17T11:11:30.126Z'
    const status = { ok: true as const, needsBackup: true, latestCommit: '880c531' }
    const young = () => shouldSuppressGitBackupReminder({ now, vaultCreatedAt: createdAt, onboardingActive: false })
    expect(young()).toBe(true)
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: undefined, onboardingActive: false })).toBe(false)

    // The check started with a current user and no createdAt, so the initial commit looked like unbacked work.
    let shown: typeof status | null = nextGitBackupPrompt({
      suppressed: false,
      shown: null,
      decision: { kind: 'prompt', status },
    })
    expect(shown).toEqual(status)
    // createdAt then arrives. The later run must clear the prompt it would otherwise leave up.
    shown = nextGitBackupPrompt({ suppressed: young(), shown, decision: 'pending' })
    expect(shown).toBeNull()

    // The same race the other way: the status call resolves only after the young createdAt is known.
    shown = nextGitBackupPrompt({
      suppressed: young(),
      shown: null,
      decision: { kind: 'prompt', status },
    })
    expect(shown).toBeNull()

    // A missing or unparseable createdAt is still not a new vault.
    expect(shouldSuppressGitBackupReminder({ now, vaultCreatedAt: 'not a date', onboardingActive: false })).toBe(false)
    expect(nextGitBackupPrompt({
      suppressed: false,
      shown: null,
      decision: { kind: 'prompt', status },
    })).toEqual(status)
  })

  it('words the prompt with the same window the status check uses', () => {
    expect(gitBackupReminderBody()).toContain(`last ${GIT_BACKUP_REMINDER_DAYS} days`)
    expect(gitBackupReminderBody()).toContain('last 5 days')
    expect(gitBackupReminderBody()).not.toContain('24 hours')
  })

  it('snoozes by writing the snooze key one cadence ahead', () => {
    const { until, settings } = gitBackupSnoozePatch(1_000)
    expect(until).toBe(1_000 + GIT_BACKUP_SNOOZE_MS)
    expect(settings).toEqual({ [GIT_BACKUP_SNOOZE_SETTINGS_KEY]: until })
  })

  describe('decideGitBackupReminder', () => {
    function harness(options: { cached?: number | null; persisted?: Array<number | null>; status?: { ok: boolean; needsBackup?: boolean } | Error | 'unavailable' } = {}) {
      let cached = options.cached ?? null
      const persisted = [...(options.persisted ?? [null, null])]
      const calls: Array<{ sinceHours: number }> = []
      const status = options.status ?? { ok: true, needsBackup: true }
      const run = () => decideGitBackupReminder({
        now: () => 500,
        cachedSnoozedUntil: () => cached,
        setCachedSnoozedUntil: (until) => { cached = until },
        readPersistedSnoozedUntil: async () => persisted.shift() ?? null,
        checkStatus: status === 'unavailable' ? undefined : async (request) => {
          calls.push(request)
          if (status instanceof Error) throw status
          return status
        },
      })
      return { run, calls, cached: () => cached }
    }

    it('asks the native check for the 5-day window and prompts when a backup is needed', async () => {
      const h = harness()
      expect(await h.run()).toEqual({ kind: 'prompt', status: { ok: true, needsBackup: true } })
      expect(h.calls).toEqual([{ sinceHours: GIT_BACKUP_REMINDER_HOURS }])
    })

    it('skips without a native check while a cached or persisted snooze is active', async () => {
      const cachedSnooze = harness({ cached: 1000 })
      expect(await cachedSnooze.run()).toEqual({ kind: 'skip' })
      expect(cachedSnooze.calls).toEqual([])
      const persistedSnooze = harness({ persisted: [1000] })
      expect(await persistedSnooze.run()).toEqual({ kind: 'skip' })
      expect(persistedSnooze.calls).toEqual([])
      expect(persistedSnooze.cached()).toBe(1000)
    })

    it('drops the prompt when the snooze was pressed while the native check ran', async () => {
      const h = harness({ persisted: [null, 1000] })
      expect(await h.run()).toEqual({ kind: 'skip' })
      expect(h.calls).toHaveLength(1)
    })

    it('clears the prompt when no backup is needed or the check fails, and skips when the build has no checker', async () => {
      expect(await harness({ status: { ok: true, needsBackup: false } }).run()).toEqual({ kind: 'clear' })
      expect(await harness({ status: { ok: false } }).run()).toEqual({ kind: 'clear' })
      expect(await harness({ status: new Error('checker crashed') }).run()).toEqual({ kind: 'clear' })
      expect(await harness({ status: 'unavailable' }).run()).toEqual({ kind: 'skip' })
    })
  })
})
