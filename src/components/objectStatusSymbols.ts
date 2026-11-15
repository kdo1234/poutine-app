import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'
import type { ObjectKind } from '../domain/types'

/** The option a status names, else the first option (a new object's). */
export function resolveStatusKey(status: string, options: Record<string, { icon: string }>) {
  const normalized = status.trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(options, normalized) ? normalized : Object.keys(options)[0] ?? ''
}

/** A kind's status field: the select whose options carry status icons (descriptor `statusIcons`), if any. */
export function objectStatusField(kind: ObjectKind): ObjectFieldSchema | undefined {
  return objectSchemas[kind].fields.find((field) => field.ui.statusOptions !== undefined)
}

export function statusOptionsOf(kind: ObjectKind) {
  return objectStatusField(kind)?.ui.statusOptions as Record<string, { icon: string; symbol?: string }> | undefined
}

/** The SF Symbol of an object's status (descriptor `statusSymbols`), or '' when the kind has none. */
export function objectStatusNativeSymbol(kind: ObjectKind, status: string | undefined): string {
  const statusOptions = statusOptionsOf(kind)
  if (!statusOptions) return ''
  return statusOptions[resolveStatusKey(String(status ?? ''), statusOptions)]?.symbol ?? ''
}
