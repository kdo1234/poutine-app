import { formatDuration } from '../domain/appLocale'
import { useEffect, useState, type RefObject } from 'react'
import { ArrowUpRight, FlaskConical, Square, Text } from 'lucide-react'
import { VirtualizedDockList } from './VirtualizedDockList'
import { cx } from '../app/uiText'
import { jobPhaseLabel } from '../eval/taskEvalHelpers'
import { nowMs } from '../domain/dateKeys'
import { formatLocalDate } from '../domain/dateDisplay'
import { evalFileName } from '../eval/taskEvalFiles'
import type { BackgroundJob } from '../app/types'
import { jobControls } from '../app/workspaceTabActions'
import { isActiveBackgroundJob, jobElapsedMs } from '../app/backgroundJobKinds'
import { TextButton } from './TextButton'
import { compareCodePoints } from '../domain/compareCodePoints'
import { EmptyState } from './FormAtoms'

export type JobsPanelProps = {
  backgroundJobs: BackgroundJob[]
  jobsPanelRef: RefObject<HTMLElement | null>
  onOpenJob: (job: BackgroundJob) => void
  onOpenJobJson: (job: BackgroundJob) => void
  onResume: (type: BackgroundJob['type']) => void
  onStop: (type: BackgroundJob['type']) => void
}

export function JobsPanel({ backgroundJobs, jobsPanelRef, onOpenJob, onOpenJobJson, onResume, onStop }: JobsPanelProps) {
  const [now, setNow] = useState(() => nowMs())
  const anyActive = backgroundJobs.some(isActiveBackgroundJob)
  useEffect(() => {
    if (!anyActive) return undefined
    const timer = setInterval(() => setNow(nowMs()), 1000)
    return () => clearInterval(timer)
  }, [anyActive])
  const sortedJobs = [...backgroundJobs].sort((left, right) => compareCodePoints(right.updatedAt, left.updatedAt))
  return (
    <section className="screen-content jobs-panel" ref={jobsPanelRef}>
      <VirtualizedDockList
        className="screen-subscroll jobs-virtual-list"
        items={sortedJobs}
        itemKey={(job) => job.id}
        estimateRowHeight={160}
        empty={<EmptyState>No jobs</EmptyState>}
      >
      {(job) => {
        const controls = jobControls(job)
        return (
          <article className={cx('job-card', `job-card-${job.phase}`)} key={job.id}>
            <header>
              <div>
                <strong>{job.title}</strong>
                <small>{jobPhaseLabel(job.phase)} · Started {formatLocalDate(job.startedAt, 'time')} · Updated {formatLocalDate(job.updatedAt, 'time')}</small>
              </div>
              <div className="job-actions">
                <TextButton icon={<ArrowUpRight />} disabled={!job.filePath && !job.sourceTabId} onClick={() => onOpenJob(job)}>
                  Open
                </TextButton>
                {job.filePath ? (
                  <button type="button" className="button-base button-icon-inline" aria-label="Show Job Details" data-tooltip="Show Job Details" onClick={() => onOpenJobJson(job)}>
                    <Text size={14} />
                  </button>
                ) : null}
                {controls.showContinue ? (
                  <TextButton icon={<FlaskConical />} onClick={() => onResume(job.type)}>
                    Continue
                  </TextButton>
                ) : null}
                {controls.showStop ? (
                  <TextButton icon={<Square />} disabled={!controls.stopEnabled} onClick={() => onStop(job.type)}>
                    Stop
                  </TextButton>
                ) : null}
              </div>
            </header>
            <dl className="job-meta">
              <div>
                <dt>Step</dt>
                <dd>{job.currentStep || 'Idle'}</dd>
              </div>
              <div>
                <dt>Elapsed</dt>
                <dd>{formatDuration(jobElapsedMs(job, now))}</dd>
              </div>
              <div>
                <dt>ETA</dt>
                <dd>{job.eta || '—'}</dd>
              </div>
              {job.filePath ? (
                <div>
                  <dt>File</dt>
                  <dd data-tooltip={job.filePath}>{evalFileName(job.filePath)}</dd>
                </div>
              ) : null}
              {job.configFilePath ? (
                <div>
                  <dt>Config</dt>
                  <dd data-tooltip={job.configFilePath}>{evalFileName(job.configFilePath)}</dd>
                </div>
              ) : null}
            </dl>
            {job.log.length > 0 ? (
              <ol className="screen-subscroll job-log">
                {job.log.slice(0, 8).map((entry, index) => <li key={`${job.id}:${index}`}>{entry}</li>)}
              </ol>
            ) : null}
          </article>
        )
      }}
      </VirtualizedDockList>
    </section>
  )
}
