import type { ObjectKind } from '../domain/types'
import { objectDisplayTitle, objectTitleConfig } from '../domain/objectTitles'
import { confirmDestructiveChoice } from '../platform/confirmDestructive'
import { compareCodePoints } from '../domain/compareCodePoints'
import { kindUntitledLabel } from '../domain/kindLabels'

function plural(count: number, noun: string, pluralNoun = `${noun}s`) {
  return `${count} ${count > 1 ? pluralNoun : noun}`
}

export type MergeChoiceRecord = { id: string; [key: string]: unknown }

type MergeChoiceRequest = {
  kind: ObjectKind
  singular: string
  plural: string
  records: readonly MergeChoiceRecord[]
  defaultSurvivorId: string
  /** The detail phrases for a survivor: its own preview, since a different pick rewrites a different set. */
  detailsFor: (survivorId: string) => readonly string[]
}

/**
 * One merge confirm for every kind (NF5, NF7, FR73): titles, never raw ids, and the
 * button the user picks is the survivor. Return keeps `defaultSurvivorId` (the smallest
 * id unless the caller already chose). Cancel returns null. The merge can be undone.
 */
async function confirmKindMerge(request: MergeChoiceRequest): Promise<string | null> {
  if (request.records.length < 2) return null
  const ordered = [...request.records].sort((left, right) => compareCodePoints(left.id, right.id))
  const labels = disambiguate(ordered.map((record) => choiceTitle(request.kind, record, request.singular)))
  const found = ordered.findIndex((record) => record.id === request.defaultSurvivorId)
  const defaultIndex = found >= 0 ? found : 0
  const detailTexts = ordered.map((record) => request.detailsFor(record.id).join(', '))
  const detail = mergeDetailSentence(labels, detailTexts, defaultIndex)
  const choice = await confirmDestructiveChoice({
    title: `Merge ${ordered.length} ${request.plural}`,
    message: `Keep "${labels[defaultIndex]}". The ${request.plural} are ${quotedList(labels)}. This merge can be undone.${detail}`,
    choices: labels,
    defaultChoice: defaultIndex,
    cancelTitle: 'Cancel',
  })
  if (choice === null) return null
  return ordered[choice]?.id ?? null
}

/** One parenthesis when every survivor has the same effects, else one sentence per survivor. */
function mergeDetailSentence(labels: readonly string[], detailTexts: readonly string[], defaultIndex: number): string {
  if (detailTexts.every((text) => text === detailTexts[defaultIndex])) return detailTexts[defaultIndex] ? ` (${detailTexts[defaultIndex]})` : ''
  return labels.map((label, index) => ` If you keep "${label}": ${detailTexts[index] || 'nothing else changes'}.`).join('')
}

function choiceTitle(kind: ObjectKind, record: MergeChoiceRecord, singular: string): string {
  const title = objectDisplayTitle(kind, record).trim()
  if (title && title !== record.id && title !== kindUntitledLabel(kind)) return title
  const config = objectTitleConfig(kind)
  if (config.untitledLabel) return config.untitledLabel
  const fallback = config.searchFallback
  if (typeof fallback === 'object' && fallback.text) return fallback.text
  return `Untitled ${singular}`
}

function disambiguate(titles: readonly string[]): string[] {
  const totals = new Map<string, number>()
  for (const title of titles) totals.set(title, (totals.get(title) ?? 0) + 1)
  const seen = new Map<string, number>()
  return titles.map((title) => {
    if ((totals.get(title) ?? 0) < 2) return title
    const next = (seen.get(title) ?? 0) + 1
    seen.set(title, next)
    return next === 1 ? title : `${title} (${next})`
  })
}

function quotedList(labels: readonly string[]): string {
  const quoted = labels.map((label) => `"${label}"`)
  if (quoted.length <= 1) return quoted[0] ?? ''
  if (quoted.length === 2) return `${quoted[0]} and ${quoted[1]}`
  return `${quoted.slice(0, -1).join(', ')}, and ${quoted.at(-1)}`
}

/** Confirms merging notes into the survivor the user picks (note orchestrators' `confirmMerge`). */
export function confirmNoteMerge(records: readonly MergeChoiceRecord[], countsFor: (survivorId: string) => { refsCount: number; assetCount: number }, defaultSurvivorId: string) {
  const detailsFor = (survivorId: string) => {
    const { refsCount, assetCount } = countsFor(survivorId)
    const details: string[] = []
    if (refsCount > 0) details.push(`${plural(refsCount, 'reference')} rewritten`)
    if (assetCount > 0) details.push(`${plural(assetCount, 'asset')} moved`)
    return details
  }
  return confirmKindMerge({ kind: 'note', singular: 'note', plural: 'notes', records, defaultSurvivorId, detailsFor })
}

/** Confirms merging tasks into the survivor the user picks (task orchestrators' `confirmMergeTask`). */
export function confirmTaskMerge(records: readonly MergeChoiceRecord[], countsFor: (survivorId: string) => { refsCount: number; childTaskCount: number }, defaultSurvivorId: string) {
  const detailsFor = (survivorId: string) => {
    const { refsCount, childTaskCount } = countsFor(survivorId)
    const details: string[] = []
    if (refsCount > 0) details.push(`${plural(refsCount, 'reference')} rewritten`)
    if (childTaskCount > 0) details.push(`${plural(childTaskCount, 'child task')} reparented`)
    details.push('1 provenance note created')
    return details
  }
  return confirmKindMerge({ kind: 'task', singular: 'task', plural: 'tasks', records, defaultSurvivorId, detailsFor })
}

/** Confirms merging people into the survivor the user picks (person orchestrators' `confirmMergePerson`). */
export function confirmPersonMerge(records: readonly MergeChoiceRecord[], countsFor: (survivorId: string) => { refsCount: number; currentUserWillChange: boolean }, defaultSurvivorId: string) {
  const detailsFor = (survivorId: string) => {
    const { refsCount, currentUserWillChange } = countsFor(survivorId)
    const details: string[] = []
    if (refsCount > 0) details.push(`${plural(refsCount, 'reference')} rewritten`)
    if (currentUserWillChange) details.push('current user updated')
    details.push('1 provenance note created')
    return details
  }
  return confirmKindMerge({ kind: 'person', singular: 'person', plural: 'people', records, defaultSurvivorId, detailsFor })
}
