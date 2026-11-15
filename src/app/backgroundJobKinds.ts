import type { BackgroundJob } from './types'

type JobType = BackgroundJob['type']

/**
 * What each background job type is and can do (A8). Every type is listed: a new type fails the build until it says. The Jobs
 * panel offers Stop and Continue only where they do something, so no button promises what the job's owner cannot do.
 *  - taskEval: the task-eval runtime owns it (pairs, eval, model comparison), not a routine, import, backup or transcription.
 *  - stop: UtilityPanel's `onStop` can stop it (the eval runtime, or the backup's cancel).
 *  - resume: the eval runtime can continue it.
 */
export const backgroundJobTypes = {
  pairs: { taskEval: true, stop: true, resume: true },
  eval: { taskEval: true, stop: true, resume: true },
  'model-comparison': { taskEval: true, stop: true, resume: true },
  routine: { taskEval: false, stop: false, resume: false },
  import: { taskEval: false, stop: false, resume: false },
  backup: { taskEval: false, stop: true, resume: false },
  transcription: { taskEval: false, stop: false, resume: false },
} as const satisfies Record<JobType, { taskEval: boolean; stop: boolean; resume: boolean }>

export type TaskEvalJobType = { [K in JobType]: (typeof backgroundJobTypes)[K]['taskEval'] extends true ? K : never }[JobType]

/** A job the task-eval runtime owns (pairs, eval, model comparison). */
export function isTaskEvalJobType(type: JobType): type is TaskEvalJobType {
  return backgroundJobTypes[type].taskEval
}

export function jobTypeCanStop(type: JobType): boolean {
  return backgroundJobTypes[type].stop
}

export function jobTypeCanResume(type: JobType): boolean {
  return backgroundJobTypes[type].resume
}

/** A job that is still going: running, paused, or being stopped (not complete or failed). */
export function isActiveBackgroundJob(job: Pick<BackgroundJob, 'phase'>): boolean {
  return job.phase === 'running' || job.phase === 'paused' || job.phase === 'stopping'
}

/** How long a job has run: its own count, else to now while it runs, else to its last update. */
export function jobElapsedMs(job: Pick<BackgroundJob, 'elapsedMs' | 'startedAt' | 'updatedAt' | 'phase'>, nowMs: number): number {
  if (job.elapsedMs !== undefined) return job.elapsedMs
  const end = isActiveBackgroundJob(job) ? nowMs : Date.parse(job.updatedAt)
  return Math.max(0, end - Date.parse(job.startedAt))
}
