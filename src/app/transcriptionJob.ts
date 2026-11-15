import { countLabelWithZero } from '../domain/listCounts'
import { nowDate } from '../domain/dateKeys'
import type { BackgroundJob } from './types'

/**
 * Transcription work on the Jobs list (R25, cross-cutting #7): the dictation owner
 * (`useTranscription`) hands out `startTranscriptionJob`, and a long transcription
 * run (today "Retry transcription") opens a `transcription` job, reports each step
 * and ends complete or failed. Opening the job opens its transcript tab.
 */

type PublishJobs = (update: (jobs: BackgroundJob[]) => BackgroundJob[]) => void

type TranscriptionJobHandle = {
  step: (text: string) => void
  end: (phase: 'complete' | 'error', text: string) => void
}

export type StartTranscriptionJob = (job: { id: string; title: string; sourceTabId?: string; step: string }) => TranscriptionJobHandle

export function transcriptionJobStarter(publishJobs: PublishJobs, now: () => string = () => nowDate().toISOString()): StartTranscriptionJob {
  return ({ id, title, sourceTabId, step }) => {
    const startedAt = now()
    publishJobs((jobs) => [
      ...jobs.filter((job) => job.id !== id),
      { id, type: 'transcription', title, sourceTabId, phase: 'running', currentStep: step, startedAt, updatedAt: startedAt, log: [step] },
    ])
    const patch = (next: Pick<BackgroundJob, 'currentStep'> & Partial<Pick<BackgroundJob, 'phase'>>) => {
      const at = now()
      publishJobs((jobs) => jobs.map((job) => (job.id === id ? { ...job, ...next, log: [...job.log, next.currentStep], updatedAt: at } : job)))
    }
    return {
      step: (text) => patch({ currentStep: text }),
      end: (phase, text) => patch({ phase, currentStep: text }),
    }
  }
}

/** "Retrying 3 segments" */
export function retryTranscriptionStart(total: number) {
  return `Retrying ${countLabelWithZero(total, 'segment')}`
}

/** "Segment 2 of 5" */
export function retryTranscriptionStep(done: number, total: number) {
  return `Segment ${Math.min(done + 1, total).toLocaleString()} of ${total.toLocaleString()}`
}

/** "Recovered 3 segments · 1 failed again" */
export function retryTranscriptionSummary(outcome: { recovered: number; failed: number }) {
  const recovered = `Recovered ${countLabelWithZero(outcome.recovered, 'segment')}`
  return outcome.failed > 0 ? `${recovered} · ${outcome.failed.toLocaleString()} failed again` : recovered
}
