/**
 * R8 live-label owner. One label for an object id: the current title, Missing
 * when the object is gone, and a detail when another object has the same title
 * (same-named people and transcripts stay distinguishable).
 *
 * Consumers: note-body object links (a linked task line in a note, TIN7),
 * poutine-view cells (A4), chat links, reference fields, and the routine
 * name on reports and run rows (B12).
 */

export const missingObjectLabel = 'Missing'

export type LiveObjectLabelInput = {
  id: string
  /** Current title. Ignored when the object does not exist. */
  title: string
  exists: boolean
  /** Shown after the title only when another entry shares that title. */
  detail?: string
}

export type LiveObjectLabel = {
  id: string
  text: string
  missing: boolean
}

/** Labels for a set of objects, disambiguating titles that collide. */
export function liveObjectLabels(entries: readonly LiveObjectLabelInput[]): LiveObjectLabel[] {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (!entry.exists) continue
    const title = entry.title.trim()
    if (!title) continue
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  return entries.map((entry) => {
    if (!entry.exists) return { id: entry.id, text: missingObjectLabel, missing: true }
    const title = entry.title.trim()
    const detail = entry.detail?.trim() ?? ''
    const ambiguous = (counts.get(title) ?? 0) > 1
    const text = title ? (ambiguous && detail ? `${title} · ${detail}` : title) : entry.id
    return { id: entry.id, text, missing: false }
  })
}

export function liveObjectLabel(entry: LiveObjectLabelInput): LiveObjectLabel {
  return liveObjectLabels([entry])[0] ?? { id: entry.id, text: entry.id, missing: false }
}

/**
 * The routine's current name. A deleted routine is Missing, never its id
 * (`Schedule: routine_…`). A routine with no name is "Schedule".
 */
export function routineNameLabel(schedule: { name?: string } | undefined, routineId: string): string {
  if (!routineId) return ''
  const name = schedule?.name?.trim() ?? ''
  return liveObjectLabel({ id: routineId, title: name || 'Schedule', exists: schedule !== undefined }).text
}

/** A run-row title whose baked routine id is replaced by the live name. Other titles stay. */
export function routineRunRowTitle(title: string, routineId: string, liveName: string): string {
  const trimmed = title.trim()
  if (!liveName || !routineId) return trimmed
  const prefixes = [`Routine: ${routineId}`, `Routine · ${routineId}`, `Schedule: ${routineId}`, `Schedule · ${routineId}`, routineId]
  for (const prefix of prefixes) {
    if (trimmed === prefix) return liveName
    if (trimmed.startsWith(`${prefix} `) || trimmed.startsWith(`${prefix}·`) || trimmed.startsWith(`${prefix} ·`)) {
      return `${liveName}${trimmed.slice(prefix.length)}`
    }
  }
  return trimmed
}

/** A list-row reference chip: the live title, or Missing. An untitled existing object uses `untitled`. */
export function referencePreviewLabel(preview: { id: string; name: string; exists: boolean }, untitled = ''): string {
  const name = preview.name.trim()
  const title = preview.exists && name && name !== preview.id ? name : untitled
  return liveObjectLabel({ id: preview.id, title, exists: preview.exists }).text
}
