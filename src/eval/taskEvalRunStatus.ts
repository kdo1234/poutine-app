import type { BackgroundJobPhase, TaskExtractionEvalStatus } from '../app/types'

/** True while a run of this job type exists in any live phase (running, paused or stopping). */
export function taskEvalRunActive(status: TaskExtractionEvalStatus): boolean {
  return status.phase !== 'idle'
}

/** The status a background job's phase gives its job type; finished phases leave the status idle. */
export function taskEvalStatusOfJobPhase(phase: BackgroundJobPhase, message: string): TaskExtractionEvalStatus {
  return phase === 'running' || phase === 'paused' || phase === 'stopping' ? { phase, message } : { phase: 'idle', message }
}

/** Pause or resume: only a live run moves between running and paused; a stopping or idle status stays. */
export function taskEvalStatusAfterPause(status: TaskExtractionEvalStatus, paused: boolean): TaskExtractionEvalStatus {
  if (paused) return status.phase === 'running' ? { ...status, phase: 'paused' } : status
  return status.phase === 'paused' ? { ...status, phase: 'running' } : status
}

/** A stop request moves any live run to stopping with its own message; an idle status stays. */
export function taskEvalStatusAfterStop(status: TaskExtractionEvalStatus, message: string): TaskExtractionEvalStatus {
  return taskEvalRunActive(status) ? { phase: 'stopping', message } : status
}
