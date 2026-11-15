import { objectSchemas } from './objectSchemas'
import { getGeneratedPreviewItems } from './ruleAdapters'
import type { ObjectKind } from './types'

/** A row's pills from its kind's `[[preview]]`: a true boolean shows its label, any other value its label and value. */
export function previewMetaItems(kind: ObjectKind, row: object) {
  const values: Record<string, unknown> = { ...row }
  const fields = objectSchemas[kind].fields
  return getGeneratedPreviewItems(kind, values).flatMap((id) => {
    const field = fields.find((candidate) => candidate.key === id)
    const value = values[id]
    const label = field?.label ?? 'Pinned'
    if (value === true) return [{ id, label, tone: 'muted' as const }]
    if (value === false || value === undefined || value === null || value === '') return []
    const text = typeof value === 'string' || typeof value === 'number' ? `${value}` : Array.isArray(value) ? value.join(', ') : ''
    return text ? [{ id, label: `${label} ${text}`, tone: 'muted' as const }] : []
  })
}
