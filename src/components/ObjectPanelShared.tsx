import { safeExternalUrl } from '../domain/safeExternalUrl'
import { useRef, type ReactNode } from 'react'
import { FileText, Link as LinkIcon, Mic, RotateCcw, Square, Users } from 'lucide-react'
import { ObjectReferenceDisplayField, type ObjectReferenceOpenHandler } from './ObjectReferenceDisplay'
import { RelatedObjectSection } from './RelatedObjectSection'
import { MicrophoneLevelMeter } from './MicrophoneLevelMeter'
import { TranscriptRecordingReadout, type DictationActionStatus } from './DictationReadouts'
import { TextButton } from './TextButton'
import { useRovingGroup } from './rovingFocus'
import { failedTranscriptionSummary } from '../app/transcriptionRetry'
import type { RelatedSectionRenderOptions } from '../app/contexts/PanelHelpersContextTypes'
import { cx } from '../app/uiText'
import { resolvedObjectReference, type ObjectReferenceKind } from '../domain/objectReferences'
import type { ObjectKind, PaperInkRow, TranscriptRecord } from '../domain/types'
import type { ObjectKindRelatedSectionConfig as RelatedSectionConfig } from '../domain/objectKindConfig'
import { EmptyState } from './FormAtoms'

export type LinkedObjectReferenceDisplayProps = {
  label: string
  kind: ObjectReferenceKind
  id?: string
  title?: string
  exists?: boolean
  onOpen?: ObjectReferenceOpenHandler
}

export function LinkedObjectReferenceDisplay({ label, kind, id, title, exists = true, onOpen }: LinkedObjectReferenceDisplayProps): ReactNode {
  if (!id) return null
  return (
    <ObjectReferenceDisplayField
      label={label}
      reference={resolvedObjectReference(kind, id, title || id, exists)}
      onOpen={exists ? onOpen : undefined}
    />
  )
}

export type ReadOnlyPeopleFieldProps = {
  personIds: readonly string[]
  personNamesForIds: (ids: readonly string[]) => string[]
  emptyLabel?: string
}

export function ReadOnlyPeopleField({ personIds, personNamesForIds, emptyLabel }: ReadOnlyPeopleFieldProps): ReactNode {
  const label = personNamesForIds(personIds).join(', ')
  if (!label && !emptyLabel) return null
  return (
    <div className="schema-field-row">
      <Users size={15} aria-hidden="true" />
      <span>{label || emptyLabel}</span>
    </div>
  )
}

export type RelatedObjectSectionModel = {
  relatedKind?: ObjectKind
  config: RelatedSectionConfig
} & RelatedSectionRenderOptions

export type RelatedObjectSectionsProps = {
  parentKind: ObjectKind
  parentId: string
  sections: readonly RelatedObjectSectionModel[]
}

export function RelatedObjectSections({ parentKind, parentId, sections }: RelatedObjectSectionsProps): ReactNode {
  return (
    <>
      {sections.map((section, index) => {
        const { relatedKind, config, ...options } = section
        return (
          <RelatedObjectSection
            key={`${relatedKind ?? config.relatedKind}:${index}`}
            parentKind={parentKind}
            parentId={parentId}
            config={config}
            options={options}
          />
        )
      })}
    </>
  )
}

/** Empty related sections collapse to one "+ Subproject · + Task · …" line (A6). */
export function EmptyRelatedSectionsLine({ actions }: {
  actions: readonly { key: string; label: string; disabled?: boolean; onClick: () => void }[]
}): ReactNode {
  if (actions.length === 0) return null
  return (
    <div className="related-list-empty-line" role="group" aria-label="Add related">
      {actions.map((action, index) => (
        <span key={action.key}>
          {index > 0 ? <span aria-hidden="true"> · </span> : null}
          <TextButton disabled={action.disabled} onClick={action.onClick}>{`+ ${action.label}`}</TextButton>
        </span>
      ))}
    </div>
  )
}

export type PanelSectionProps = {
  title?: string
  className?: string
  headingClassName?: string
  status?: ReactNode
  emptyLabel?: string
  children?: ReactNode
}

export function PanelSection({ title, className, headingClassName = 'transcript-section-heading', status, emptyLabel, children }: PanelSectionProps): ReactNode {
  const hasChildren = children !== undefined && children !== null
  return (
    <section className={className}>
      {title ? <h2 className={headingClassName}>{title}</h2> : null}
      {status}
      {hasChildren ? children : emptyLabel ? <EmptyState>{emptyLabel}</EmptyState> : null}
    </section>
  )
}

type ObjectTabItem<T extends string> = {
  id: T
  label: string
}

export type ObjectTabsProps<T extends string> = {
  tabs: readonly ObjectTabItem<T>[]
  activeTab: T
  ariaLabel: string
  className?: string
  /** The tab buttons' class (default `button-tab`). */
  tabClassName?: string
  onChange: (tab: T) => void
}

/**
 * A tab strip: one Tab stop (the selected tab), Left/Right (wrapping), Home and End move between the
 * tabs and select the one they reach (APG automatic activation; R7c, KF11).
 */
export function ObjectTabs<T extends string>({ tabs, activeTab, ariaLabel, className = 'object-tabs', tabClassName = 'button-tab', onChange }: ObjectTabsProps<T>): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null)
  useRovingGroup(ref, { orientation: 'horizontal', wrap: true, holderSelector: '[aria-selected="true"]' })
  return (
    <div ref={ref} className={className} role="tablist" aria-label={ariaLabel}>
      {tabs.map((item) => (
        <TextButton
          key={item.id}
          role="tab"
          aria-selected={activeTab === item.id}
          className={cx(tabClassName, activeTab === item.id && 'active button-selected')}
          onFocus={() => { if (activeTab !== item.id) onChange(item.id) }}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </TextButton>
      ))}
    </div>
  )
}

export type MetadataGridProps = {
  rows: ReadonlyArray<readonly [string, string | undefined | null]>
  className?: string | null
}

export function MetadataGrid({ rows, className = 'metadata-grid' }: MetadataGridProps): ReactNode {
  const content = rows.map(([label, value]) => value ? <div key={label}><strong>{label}</strong><span>{value}</span></div> : null)
  if (className === null) return <>{content}</>
  return <div className={className}>{content}</div>
}

type ResourceLinkItem = {
  key: string
  label?: string
  value?: string
  href?: string
  icon?: 'link' | 'file'
}

export type ResourceLinkListProps = {
  items: readonly ResourceLinkItem[]
  className?: string | null
}

export function ResourceLinkList({ items, className = 'resource-link-list' }: ResourceLinkListProps): ReactNode {
  const content = items.map((item) => {
    const value = item.value ?? ''
    if (!value && item.key !== 'uri') return null
    const icon = item.icon === 'link' ? <LinkIcon size={15} aria-hidden="true" /> : <FileText size={15} aria-hidden="true" />
    // SEC-2: a record's URI is untrusted; only allowlisted schemes become a link.
    const href = safeExternalUrl(item.href)
    return (
      <div key={item.key}>
        {icon}
        {href ? <a href={href} target="_blank" rel="noreferrer">{value || item.label}</a> : <span>{value || item.label}</span>}
      </div>
    )
  })
  if (className === null) return <>{content}</>
  return <div className={className}>{content}</div>
}

export type PaperRowsPreviewProps = {
  rows: readonly PaperInkRow[]
  summarize: (row: PaperInkRow, index: number) => { label: string; text: string; meta: string }
}

export function PaperRowsPreview({ rows, summarize }: PaperRowsPreviewProps): ReactNode {
  return (
    <div className="object-row-preview-list" aria-label="Page rows">
      {rows.length ? rows.map((row, index) => {
        const summary = summarize(row, index)
        return (
          <div className="object-row-preview" key={row.rowId}>
            <strong>{summary.label}</strong>
            <span>{summary.text}</span>
            <small>{summary.meta}</small>
          </div>
        )
      }) : <EmptyState>No rows</EmptyState>}
    </div>
  )
}

export type TranscriptRecorderState = {
  workspaceReady: boolean
  record: TranscriptRecord
  liveTranscriptId?: string
  liveTranscribing: boolean
  liveSuggestionPending: boolean
  liveTranscriptNotice: { kind: string; message: string }
  liveTaskExtractionNotice: { kind: string; message: string }
  /** Explicit meter level; omitted in the app so the meter reads the live microphone level store. */
  microphoneLevel?: number
  startLiveTranscript: (record: TranscriptRecord) => void | Promise<void>
  stopLiveTranscript: () => void
  /** Desktop (E2): chunks whose transcription failed and whose audio is kept for a retry. */
  failedTranscriptionCount?: number
  retryingTranscription?: boolean
  retryTranscriptionError?: string
  onRetryTranscription?: () => void
}

export function TranscriptRecorderStatus({
  workspaceReady,
  record,
  liveTranscriptId,
  liveTranscribing,
  liveSuggestionPending,
  liveTranscriptNotice,
  liveTaskExtractionNotice,
  microphoneLevel,
  startLiveTranscript,
  stopLiveTranscript,
  failedTranscriptionCount = 0,
  retryingTranscription = false,
  retryTranscriptionError = '',
  onRetryTranscription,
}: TranscriptRecorderState): ReactNode {
  const isLive = liveTranscriptId === record.id
  const audioStatusTitle = isLive ? 'Recording' : liveTranscribing ? 'Transcribing' : 'Ready to record'
  const taskExtractionStatusActive = liveSuggestionPending || liveTaskExtractionNotice.kind === 'error'
  const liveStatusTitle = liveSuggestionPending && !isLive && !liveTranscribing
    ? 'Extracting tasks'
    : !isLive && !liveTranscribing && liveTaskExtractionNotice.kind === 'complete'
      ? liveTaskExtractionNotice.message
      : !isLive && !liveTranscribing && liveTaskExtractionNotice.kind === 'error'
        ? 'Task extraction failed.'
        : audioStatusTitle
  const audioStatusDetail = (isLive || liveTranscribing) && liveTranscriptNotice.message !== audioStatusTitle ? liveTranscriptNotice.message : ''
  const taskExtractionDetail = liveSuggestionPending
    ? liveTaskExtractionNotice.message || 'Extracting tasks.'
    : liveTaskExtractionNotice.kind === 'error' && liveStatusTitle !== liveTaskExtractionNotice.message
      ? liveTaskExtractionNotice.message
      : (isLive || liveTranscribing) && liveTaskExtractionNotice.kind === 'complete'
        ? liveTaskExtractionNotice.message
        : ''
  const liveStatusDetails = [
    !liveSuggestionPending ? audioStatusDetail : '',
    taskExtractionStatusActive ? taskExtractionDetail : '',
  ].filter(Boolean)
  const showStatus = isLive || liveTranscribing || taskExtractionStatusActive
  // Recording surfaces use the dictation owner's readout (E2, R25);
  // only the idle task-extraction status keeps its own text.
  const dictationStatus: DictationActionStatus | null = isLive
    ? liveTranscriptNotice.kind === 'paused' ? 'paused' : 'recording'
    : liveTranscribing ? 'transcribing' : null

  const statusContent = !showStatus ? null : dictationStatus ? (
    <TranscriptRecordingReadout status={dictationStatus} label={liveStatusTitle} details={liveStatusDetails} microphoneLevel={microphoneLevel} />
  ) : (
    <>
      <MicrophoneLevelMeter active={false} className="transcript-status-meter" level={microphoneLevel} />
      <span>
        <strong>{liveStatusTitle}</strong>
        {liveStatusDetails.map((detail) => <small key={detail}>{detail}</small>)}
      </span>
    </>
  )

  const showRetry = !isLive && !liveTranscribing && failedTranscriptionCount > 0 && Boolean(onRetryTranscription)

  return (
    <div className={cx('transcript-status', isLive && 'is-recording', isLive && `is-${liveTranscriptNotice.kind}`, liveTranscribing && 'is-transcribing', liveSuggestionPending && 'is-task-extracting', liveTaskExtractionNotice.kind === 'error' && 'is-error', showRetry && 'has-retry')}>
      <TextButton className={cx(isLive && 'button-recording')} icon={isLive ? <Square /> : <Mic />} disabled={!workspaceReady || (!isLive && liveTranscribing)} onClick={() => isLive ? stopLiveTranscript() : void startLiveTranscript(record)}>
        {isLive ? 'Stop recording' : 'Start recording'}
      </TextButton>
      {/* Always mounted so screen readers announce changes; empty when idle. */}
      <div className="transcript-status-main" role="status">
        {statusContent}
        {showRetry ? <small className="transcript-status-retry-detail">{failedTranscriptionSummary(failedTranscriptionCount)}</small> : null}
        {showRetry && retryTranscriptionError ? <small className="transcript-status-retry-detail is-error">{retryTranscriptionError}</small> : null}
      </div>
      {showRetry ? (
        <TextButton icon={<RotateCcw size={14} />} disabled={retryingTranscription} onClick={onRetryTranscription}>
          {retryingTranscription ? 'Retrying…' : 'Retry transcription'}
        </TextButton>
      ) : null}
    </div>
  )
}
