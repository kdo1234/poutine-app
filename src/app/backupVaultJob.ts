import { errorMessageOr } from '../domain/errors'
import { countLabelWithZero } from '../domain/listCounts'
import { formatByteSize } from '../domain/onDeviceModels'
import type { BackgroundJob } from './types'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { nowDate } from '../domain/dateKeys'

/**
 * File → Back Up Vault as a Jobs entry (PF14). Main copies the vault and reports files and bytes
 * while it does; the first report (the folder is chosen and the copy has started) opens a
 * `backup` job, each report updates its step, and the job ends saved, cancelled (the Jobs
 * panel's Stop, `cancelBackupVault`) or failed. Success is also main's "Vault backup saved"
 * notification.
 */

type BackupApi = {
  /** Resolves the saved path or a cancel; a failure rejects (R14). */
  backupVault: (root: string) => Promise<{ ok: true; path: string } | { ok: false; reason: 'cancelled'; cancelled?: true }>
  onBackupVaultProgress?: (callback: (progress: { files: number; bytes: number }) => void) => () => void
}

export type BackupVaultJobDeps = {
  vaultPath: string
  api: BackupApi
  publishJobs: (update: (jobs: BackgroundJob[]) => BackgroundJob[]) => void
  now?: () => string
}

export const backupJobId = 'vault-backup'

/** "Copied 1234 files · 45 MB" */
export function backupProgressStep(progress: { files: number; bytes: number }): string {
  return `Copied ${countLabelWithZero(progress.files, 'file')} · ${formatByteSize(progress.bytes)}`
}

export async function runBackupVaultJob(deps: BackupVaultJobDeps) {
  const now = deps.now ?? (() => nowDate().toISOString())
  let started = false
  let lastStep = ''
  const unsubscribe = deps.api.onBackupVaultProgress?.((progress) => {
    lastStep = backupProgressStep(progress)
    const at = now()
    if (!started) {
      started = true
      const name = pathBaseName(deps.vaultPath)
      deps.publishJobs((jobs) => [
        ...jobs.filter((job) => job.id !== backupJobId),
        { id: backupJobId, type: 'backup', title: `Backup · ${name}`, phase: 'running', currentStep: lastStep, startedAt: at, updatedAt: at, log: [`Backing up ${deps.vaultPath}`] },
      ])
      return
    }
    deps.publishJobs((jobs) => jobs.map((job) => (job.id === backupJobId ? { ...job, currentStep: lastStep, updatedAt: at } : job)))
  })
  const finishJob = (ended: Partial<BackgroundJob>) => {
    if (!started) return
    const at = now()
    deps.publishJobs((jobs) => jobs.map((job) => (job.id === backupJobId ? { ...job, ...ended, log: [...job.log, ...(ended.log ?? [])], updatedAt: at } : job)))
  }
  try {
    const result = await deps.api.backupVault(deps.vaultPath).catch((error: unknown) => {
      finishJob({ phase: 'error', currentStep: errorMessageOr(error, 'The backup failed.') })
      throw error
    })
    finishJob(result.ok
      ? { phase: 'complete', currentStep: `Saved · ${lastStep}`, log: [`Saved to ${result.path}`] }
      : { phase: 'cancelled', currentStep: 'Cancelled. Nothing was kept.' })
    return result
  } finally {
    unsubscribe?.()
  }
}
