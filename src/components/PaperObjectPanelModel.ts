import { formatLocalDate } from '../domain/dateDisplay'
import { objectKindForId } from '../domain/objectKindConfig'
import type { DeviceClass } from '../app/deviceClass'
import { isPhoneDeviceClass } from '../app/deviceClass'
import type { PaperInkDocument, PaperInkRow, PaperLayout, PaperRecord } from '../domain/types'
import type { NativePaperEditorOpenOptions } from '../platform/poutinePaperEditor'

type PaperRowSummaryDeps = {
  personNamesForIds: (ids: readonly string[]) => string[]
  formatDate?: (value: string) => string
}

function recognitionPhaseLabel(phase: 'htrWait' | 'htr' | 'normWait' | 'norm' | undefined) {
  if (phase === 'normWait') return 'Norm wait'
  if (phase === 'norm') return 'Norm'
  if (phase === 'htrWait') return 'HTR wait'
  return 'HTR'
}

function uniqueNonEmpty(values: string[]) {
  const seen = new Set<string>()
  return values
    .map((value) => value.trim())
    .filter((value) => {
      if (!value || seen.has(value)) return false
      seen.add(value)
      return true
    })
}

export function paperRowObjectViewSummary(row: PaperInkRow, rowIndex: number, deps: PaperRowSummaryDeps) {
  const fields = row.savedObjectFields ?? {}
  const cellText = (key: string) => row.cells.find((cell) => cell.key === key)?.extractedText.trim() ?? ''
  const savedOrCell = (key: string) => (fields[key] ?? cellText(key)).trim()
  const title = savedOrCell('title')
  const body = savedOrCell('body')
  const extracted = savedOrCell('extracted')
  const titleBody = uniqueNonEmpty([title || extracted, body && body !== title ? body : '']).join(' · ')
  const assignee = savedOrCell('assignee')
  const assigneeLabel = objectKindForId(assignee) === 'person'
    ? deps.personNamesForIds([assignee])[0] ?? assignee
    : assignee
  const dueDate = savedOrCell('dueDate')
  const urgentSource = Object.prototype.hasOwnProperty.call(fields, 'urgent') ? fields.urgent ?? '' : cellText('urgent')
  const urgentValue = urgentSource.trim().toLowerCase()
  const urgent = urgentValue === 'true' || urgentValue === 'yes' || urgentValue === 'y'
  const statusCell = row.cells.find((cell) => cell.recognitionStatus === 'recognizing' || cell.recognitionStatus === 'error')
  const status = statusCell?.recognitionStatus === 'error'
    ? 'HTR error'
    : statusCell?.recognitionStatus === 'recognizing'
      ? recognitionPhaseLabel(statusCell.recognitionPhase)
      : ''
  const details = uniqueNonEmpty([
    titleBody,
    assigneeLabel ? `Assignee: ${assigneeLabel}` : '',
    dueDate ? `Due: ${(deps.formatDate ?? ((value: string) => formatLocalDate(value)))(dueDate)}` : '',
    urgent ? 'Urgent' : '',
  ])
  return {
    label: row.type === 'task' ? 'Task' : 'Note',
    text: details.join(' · ') || 'No extracted text',
    meta: uniqueNonEmpty([`Row ${rowIndex + 1}`, status]).join(' · '),
  }
}

export function paperInkViewOnlyText(deviceClass: DeviceClass) {
  if (isPhoneDeviceClass(deviceClass)) return 'Drawings are view only on iPhone.'
  return 'Drawings are view only on this device. Pan or zoom the drawing to inspect it.'
}

/** Whether the paper's native ink sidecar exists: `unknown` while the read is pending. */
export type PaperSidecarPresence = 'present' | 'absent' | 'unknown'

function paperInkDocumentHasContent(document: Pick<PaperInkDocument, 'rows' | 'headerCells' | 'strokes' | 'regions'>) {
  return document.rows.length > 0
    || (document.strokes?.length ?? 0) > 0
    || (document.regions?.length ?? 0) > 0
    || document.headerCells.some((cell) => cell.strokes.length > 0)
}

/**
 * Whether a loaded sidecar locks the Layout field. It locks when it holds
 * ink (never convert ink) or when it matches the saved (TOML) layout. An
 * empty sidecar of the other layout (written by the wrong editor) does not
 * lock, so the paper can be repaired. Mirrors native `digitalPaperEditorLayout`.
 */
export function paperSidecarPresence(
  document: Pick<PaperInkDocument, 'layout' | 'rows' | 'headerCells' | 'strokes' | 'regions'>,
  savedLayout: PaperLayout | undefined,
): PaperSidecarPresence {
  if (paperInkDocumentHasContent(document)) return 'present'
  return (document.layout ?? 'grid') === (savedLayout ?? 'grid') ? 'present' : 'absent'
}

/**
 * Options for "Edit with Apple Pencil": carries the layout the panel shows
 * right now (an unsaved draft change included), so native never opens the
 * editor from a stale TOML layout.
 */
export function nativePaperEditorOpenOptions(
  page: Pick<PaperRecord, 'id'> & Partial<Pick<PaperRecord, 'layout'>>,
  context: { layoutDraft: unknown; vaultId?: string; title?: string; currentUserId?: string; root?: string; selectedModel?: { provider: string; model: string } },
): NativePaperEditorOpenOptions {
  const layout: PaperLayout = context.layoutDraft === 'freeform' || context.layoutDraft === 'grid' ? context.layoutDraft : (page.layout ?? 'grid')
  return {
    vaultId: context.vaultId,
    root: context.root,
    paperId: page.id,
    title: context.title,
    mode: 'edit',
    currentUserId: context.currentUserId,
    layout,
    // The native cleanup can only run an on-device model (AI8).
    ...(context.selectedModel?.provider === 'mlx' ? { modelId: context.selectedModel.model } : {}),
  }
}

/**
 * "Edit with Apple Pencil": when the panel's layout differs from the saved
 * layout, persist it first and only open the editor once the TOML is written
 * (the native save guard compares against it). Throws, without opening,
 * when the save does not succeed.
 */
export async function openNativePaperEditorAfterLayoutSave<T>(
  page: Pick<PaperRecord, 'id'> & Partial<Pick<PaperRecord, 'layout'>>,
  context: { layoutDraft: unknown; vaultId?: string; title?: string; currentUserId?: string; root?: string; selectedModel?: { provider: string; model: string } },
  actions: { save: () => unknown; open: (options: NativePaperEditorOpenOptions) => Promise<T> },
): Promise<T> {
  const options = nativePaperEditorOpenOptions(page, context)
  if (options.layout !== (page.layout ?? 'grid')) {
    const saved = await Promise.resolve(actions.save())
    if (saved !== true) throw new Error("Couldn't save the paper layout. Try again before editing.")
  }
  return actions.open(options)
}
