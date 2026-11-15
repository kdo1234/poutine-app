import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { LearnPack, ReplayStep } from '../domain/packTypes.ts'
import { TextButton } from '../../components/TextButton'
import type { MasteryState } from '../domain/mastery.ts'
import { gptMapStations, stationMastery, stationRecall, type MapStation } from '../domain/gptMap.ts'
import { StatusDot } from './PathView'

export interface GptMapViewProps {
  pack: LearnPack
  statusFor: (conceptId: string) => MasteryState
  recallFor?: (conceptId: string) => number | null
  onSelectConcept: (conceptId: string) => void
}

/** "Replay the sentence" (PLAN.md §17 item 7): one station of the running example's journey at a time. */
function ReplayPanel({ steps, index, onStep, onStop }: { steps: readonly ReplayStep[]; index: number; onStep: (index: number) => void; onStop: () => void }): ReactNode {
  const step = steps[index]
  if (!step) return null
  return (
    <section className="learn-map-replay" aria-label="Replay">
      <p className="learn-map-replay-step">{`Step ${index + 1} of ${steps.length} · ${step.station}`}</p>
      <p className="learn-map-replay-shows"><code>{step.shows}</code></p>
      <p className="learn-map-replay-says">{step.says}</p>
      <div className="learn-map-replay-actions">
        <TextButton disabled={index === 0} onClick={() => onStep(index - 1)}>Back</TextButton>
        {index < steps.length - 1
          ? <TextButton onClick={() => onStep(index + 1)}>Next</TextButton>
          : <TextButton onClick={onStop}>Done</TextButton>}
        <TextButton variant="subtle" onClick={onStop}>Stop</TextButton>
      </div>
    </section>
  )
}

function StationRow({ station, statusFor, recallFor, open, onToggle, onSelectConcept, current }: {
  current?: boolean
  station: MapStation
  statusFor: GptMapViewProps['statusFor']
  recallFor?: GptMapViewProps['recallFor']
  open: boolean
  onToggle: () => void
  onSelectConcept: (id: string) => void
}): ReactNode {
  const status = stationMastery(station.pages.map((page) => statusFor(page.id)))
  const doneCount = station.pages.filter((page) => isDoneStatus(statusFor(page.id))).length
  const recall = stationRecall(station.pages.map((page) => recallFor?.(page.id) ?? null))
  return (
    <li className="learn-map-station" data-branch={station.branch} data-replay={current ? 'current' : undefined} aria-current={current ? 'step' : undefined}>
      <button type="button" className="button-base learn-map-station-button" aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight data-directional size={14} aria-hidden="true" />}
        <StatusDot status={status} recall={recall} />
        <span className="learn-map-station-name">{station.station}</span>
        <span className="learn-map-station-count">{`${doneCount} / ${station.pages.length} ${station.pages.length === 1 ? 'page' : 'pages'}`}</span>
      </button>
      <span className="learn-map-station-fill" aria-hidden="true">
        <span style={{ width: `${station.pages.length ? (doneCount / station.pages.length) * 100 : 0}%` }} />
      </span>
      {open ? (
        <ul className="learn-map-pages">
          {station.pages.map((page) => (
            <li key={page.id}>
              <TextButton className="learn-map-page" unwrappedChildren onClick={() => onSelectConcept(page.id)}>
                <StatusDot status={statusFor(page.id)} recall={recallFor?.(page.id) ?? null} />
                <span>{page.title}</span>
              </TextButton>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="learn-map-output">{`↓ ${station.output}`}</p>
    </li>
  )
}

/**
 * The whole GPT on one screen (PLAN.md §16.2 item 8): each pipeline station, the shape of what
 * leaves it, and how well you know its pages. Tap a station to list its pages; tap a page to open it.
 */
export function GptMapView({ pack, statusFor, recallFor, onSelectConcept }: GptMapViewProps): ReactNode {
  const stations = useMemo(() => gptMapStations(pack.concepts), [pack.concepts])
  const [open, setOpen] = useState<string | null>(null)
  const replay = pack.replay ?? []
  const [replayAt, setReplayAt] = useState<number | null>(null)
  const replayStation = replayAt === null ? null : replay[replayAt]?.station ?? null
  const totalPages = stations.reduce((sum, station) => sum + station.pages.length, 0)
  const totalDone = stations.reduce((sum, station) => sum + station.pages.filter((page) => isDoneStatus(statusFor(page.id))).length, 0)
  const core = stations.filter((station) => !station.branch)
  const branches = stations.filter((station) => station.branch)
  const row = (station: MapStation) => (
    <StationRow
      key={station.station}
      station={station}
      statusFor={statusFor}
      recallFor={recallFor}
      open={open === station.station}
      current={replayStation === station.station}
      onToggle={() => setOpen((current) => (current === station.station ? null : station.station))}
      onSelectConcept={onSelectConcept}
    />
  )
  return (
    <div className="learn-map-view">
      <p className="learn-map-intro">The whole GPT, top to bottom. Each arrow shows what one station hands to the next.</p>
      <p className="learn-map-progress">{`${totalDone} of ${totalPages} pages done`}</p>
      {replay.length > 0 ? (
        replayAt === null ? (
          <TextButton className="learn-map-replay-start" onClick={() => setReplayAt(0)}>Replay "the cat sat on the"</TextButton>
        ) : (
          <ReplayPanel steps={replay} index={replayAt} onStep={setReplayAt} onStop={() => setReplayAt(null)} />
        )
      ) : null}
      <ol className="learn-map-stations" aria-label="The GPT pipeline">{core.map(row)}</ol>
      {branches.length > 0 ? (
        <>
          <h3 className="learn-map-branch-title">Built on the same pipeline</h3>
          <ul className="learn-map-stations" aria-label="Built on the same pipeline">{branches.map(row)}</ul>
        </>
      ) : null}
    </div>
  )
}

function isDoneStatus(status: MasteryState): boolean {
  return status === 'done' || status === 'mastered'
}
