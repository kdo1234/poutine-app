import { Fragment, Suspense, type ReactNode } from 'react'
import { useDeviceClass } from '../app/deviceClassContext'
import { localDateKey } from '../app/uiText'
import { enumOptionLabel } from '../domain/enumLabels'
import { usePanelKit } from '../app/contexts/PanelHelpersContextHooks'
import { selectFormFields, withFormLabel, type FormSlot } from '../domain/objectFormFields'
import { objectSchemas } from '../domain/objectSchemas'
import { unknownScalarText } from '../domain/unknownText'
import type { ObjectKind, ObjectKindRecordMap } from '../domain/types'
import { PeopleArrayField } from './PeopleArrayField'
import { FormReferenceControl } from './FormReferenceControl'
import { FormReferenceListControl } from './FormReferenceListControl'
import { FormTagsControl } from './FormTagsControl'
import { widgets, type WidgetName } from './widgets/widgetMap'
import type { LazyWidget } from './widgets/widgetTypes'
import { formDictation } from './formDictation'

export type ObjectFormFieldsProps<K extends ObjectKind = ObjectKind> = {
  kind: K
  record: ObjectKindRecordMap[K]
  draft: Readonly<Record<string, unknown>>
  errors?: Readonly<Record<string, string>>
  disabled: boolean
  onChange: (key: string, value: unknown) => void
  slots?: readonly FormSlot[]
  hiddenFields?: readonly string[]
  /** Fields shown but not editable, decided per record (a person's directory-managed names). */
  readOnlyFields?: readonly string[]
  /** The panel says this object is new: `focusWhen = "new"` applies. */
  newObject?: boolean
  draftSessionKey?: string
}

export function ObjectFormFields<K extends ObjectKind>({ kind, record, draft, errors = {}, disabled, onChange, slots, hiddenFields, readOnlyFields, newObject = false, draftSessionKey }: ObjectFormFieldsProps<K>): ReactNode {
  const device = useDeviceClass()
  const { renderSchemaInput } = usePanelKit()
  const fields = selectFormFields(kind, { values: { ...record, ...draft }, device, today: localDateKey(), slots, hiddenFields })
  const locked = disabled || (record as { system?: boolean }).system === true
  const errorKey = `${kind}:${record.id}`
  return <>{fields.map((field) => {
    const fieldDisabled = locked || field.ui.readOnly === true || Boolean(readOnlyFields?.includes(field.key))
    const error = errors[field.key] ?? ''
    const raw = draft[field.key]
    if (field.ui.widget) {
      const Widget = widgets[field.ui.widget as WidgetName] as LazyWidget
      return (
        <Suspense key={field.key} fallback={null}>
          <Widget kind={kind} record={record} recordId={record.id} errorKey={errorKey} field={withFormLabel(field)} fields={field.ui.widgetFields ?? [field.key]} value={raw} error={error} disabled={fieldDisabled} onChange={onChange} />
        </Suspense>
      )
    }
    switch (field.ui.control) {
      case 'reference':
        return <FormReferenceControl key={field.key} kind={kind} recordId={record.id} errorKey={errorKey} field={field} value={unknownScalarText(raw)} error={error} disabled={fieldDisabled} onChange={onChange} />
      case 'reference-list':
        return field.references === 'person'
          ? <PeopleArrayField key={field.key} kind={kind} record={record} field={field} error={error} />
          : <FormReferenceListControl key={field.key} recordId={record.id} errorKey={errorKey} field={field} value={raw} error={error} disabled={fieldDisabled} onChange={onChange} />
      case 'tag-list':
        return <FormTagsControl key={field.key} errorKey={errorKey} field={field} value={raw} disabled={fieldDisabled} onChange={onChange} />
      default: {
        const value: string | boolean = typeof raw === 'boolean' ? raw : unknownScalarText(raw)
        return <Fragment key={field.key}>{renderSchemaInput({
          field: withFormLabel(field),
          value,
          dictationId: `${kind}:${record.id}:${field.key}`,
          dictationLabel: `${kind} ${field.label.toLowerCase()}`,
          dictation: formDictation(field),
          sessionKey: draftSessionKey ?? record.id,
          disabled: fieldDisabled,
          error,
          preview: false,
          inline: field.ui.inline === true,
          fullWidth: field.ui.control === 'textarea' || field.ui.fullWidth === true,
          autoFocus: field.ui.focusWhen === 'new' && newObject && String(value).trim() === '',
          renameTarget: field.key === objectSchemas[kind].displayField,
          enumOptionLabel: field.ui.optionLabels ? (option: string) => field.ui.optionLabels?.[option] ?? enumOptionLabel(option) : undefined,
          onChange: (next) => onChange(field.key, next),
        })}</Fragment>
      }
    }
  })}</>
}
