import { describe, expect, it } from 'vitest'
import { backupJobId, backupProgressStep, runBackupVaultJob } from './backupVaultJob'
import type { BackgroundJob } from './types'
import { at } from '../test/at';

type BackupAnswer = { ok: true; path: string } | { ok: false; reason: 'cancelled'; cancelled?: true } | Error

function harness(result: BackupAnswer, reports: Array<{ files: number; bytes: number }>) {
  let jobs: BackgroundJob[] = []
  let listener: ((progress: { files: number; bytes: number }) => void) | null = null
  let unsubscribed = false
  const run = () => runBackupVaultJob({
    vaultPath: '/Users/example/Notes',
    now: () => '2026-10-25T12:00:00.000Z',
    publishJobs: (update) => { jobs = update(jobs) },
    api: {
      onBackupVaultProgress: (callback) => {
        listener = callback
        return () => { unsubscribed = true }
      },
      backupVault: async () => {
        for (const report of reports) listener?.(report)
        if (result instanceof Error) throw result
        return result
      },
    },
  })
  return { run, jobs: () => jobs, unsubscribed: () => unsubscribed }
}

describe('Back Up Vault job (PF14)', () => {
  it('says files and bytes', () => {
    expect(backupProgressStep({ files: 1, bytes: 500 })).toBe('Copied 1 file · 500 bytes')
    expect(backupProgressStep({ files: 3, bytes: 2_500_000 })).toBe('Copied 3 files · 3 MB')
  })

  it('opens a job on the first report, follows the copy and ends saved', async () => {
    const h = harness({ ok: true, path: '/Users/example/Notes backup 1' }, [{ files: 1, bytes: 10 }, { files: 4, bytes: 4_000 }])
    await h.run()
    const job = at(h.jobs(), 0)
    expect(job).toMatchObject({ id: backupJobId, type: 'backup', title: 'Backup · Notes', phase: 'complete', currentStep: 'Saved · Copied 4 files · 4 KB' })
    expect(job.log.at(-1)).toBe('Saved to /Users/example/Notes backup 1')
    expect(h.unsubscribed()).toBe(true)
  })

  it('ends a cancelled or failed copy as such, and opens no job when the folder picker was cancelled', async () => {
    const cancelled = harness({ ok: false, reason: 'cancelled', cancelled: true }, [{ files: 2, bytes: 20 }])
    await cancelled.run()
    expect(cancelled.jobs()[0]).toMatchObject({ phase: 'cancelled', currentStep: 'Cancelled. Nothing was kept.' })
    const failed = harness(new Error('Disk full.'), [{ files: 2, bytes: 20 }])
    await expect(failed.run()).rejects.toThrow('Disk full.')
    expect(failed.jobs()[0]).toMatchObject({ phase: 'error', currentStep: 'Disk full.' })
    const picker = harness({ ok: false, reason: 'cancelled' }, [])
    await picker.run()
    expect(picker.jobs()).toEqual([])
  })
})
