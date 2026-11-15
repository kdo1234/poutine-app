import type { DeviceClass } from './deviceClass'
import { objectSchemas, type ObjectFieldSchema } from './objectSchemas'
import { evaluateFieldCondition } from './ruleExpression'
import type { ObjectKind } from './types'

export type FormSlot = 'location' | 'title' | 'body' | 'after'
const formSlots: readonly FormSlot[] = ['location', 'title', 'body', 'after']

const platformOf = (device: DeviceClass) => (device === 'ipad' || device === 'iphone' ? device : 'desktop')

export type SelectFormFieldsInput = {
  /** The record with its draft on top. */
  values: Readonly<Record<string, unknown>>
  device: DeviceClass
  today: string
  slots?: readonly FormSlot[]
  /** Hidden by a check that can't be data (a paper's sidecar). Their drafts stay. */
  hiddenFields?: readonly string[]
}

/** The fields a kind's form draws, in draw order. Hidden fields keep their drafts: this only chooses what shows. */
export function selectFormFields(kind: ObjectKind, input: SelectFormFieldsInput): ObjectFieldSchema[] {
  const slots = input.slots ?? formSlots
  const platform = platformOf(input.device)
  const rank = (field: ObjectFieldSchema) => formSlots.indexOf(field.ui.slot ?? 'body')
  return objectSchemas[kind].fields
    .filter((field) => field.ui.panelHidden !== true)
    .filter((field) => slots.includes(field.ui.slot ?? 'body'))
    .filter((field) => !input.hiddenFields?.includes(field.key))
    .filter((field) => !field.ui.platforms || field.ui.platforms.includes(platform))
    .filter((field) => !field.ui.showWhen || evaluateFieldCondition(field.ui.showWhen, input.values, input.today))
    .sort((a, b) => rank(a) - rank(b) || a.ui.order - b.ui.order)
}

/** The form's label for a field: `panelLabel` over `label`. */
export function withFormLabel(field: ObjectFieldSchema): ObjectFieldSchema {
  return field.ui.panelLabel ? { ...field, label: field.ui.panelLabel } : field
}
