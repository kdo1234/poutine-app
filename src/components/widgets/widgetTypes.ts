import type { ComponentType, LazyExoticComponent } from 'react'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { ObjectKind, ObjectKindRecordMap } from '../../domain/types'

/**
 * What every widget gets. `draftKey` from exceptions.md 3.2 isn't here: drafts are keyed by the
 * object id since B1b, so it would always equal `recordId`.
 */
export type WidgetProps<K extends ObjectKind = ObjectKind> = {
  kind: K
  record: ObjectKindRecordMap[K]
  recordId: string
  /** Touched and error tracking: `<kind>:<id>`. */
  errorKey: string
  /** The field that names this widget, its `panelLabel` applied. */
  field: ObjectFieldSchema
  /** `widgetFields`, or just this field's key. */
  fields: readonly string[]
  /** This field's draft value. */
  value: unknown
  error: string
  disabled: boolean
  onChange: (key: string, value: unknown) => void
}

export type LazyWidget<K extends ObjectKind = ObjectKind> = LazyExoticComponent<ComponentType<WidgetProps<K>>>
