import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { objectSchemas, type ObjectFieldSchema } from '../domain/objectSchemas'
import type { ObjectKind, TaskRecord } from '../domain/types'
import { noMic } from '../../scripts/dev/codemods/f1b-dictation.mjs'
import { unknownScalarText } from '../domain/unknownText'
import { ObjectFormFields } from './ObjectFormFields'
import { formDictation } from './formDictation'

const widgetProps = vi.hoisted(() => ({ seen: [] as Array<Record<string, unknown>> }))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({ renderSchemaInput: () => null }),
}))
vi.mock('./PeopleArrayField', () => ({ PeopleArrayField: () => null }))
vi.mock('./FormReferenceControl', () => ({ FormReferenceControl: () => null }))
vi.mock('./FormReferenceListControl', () => ({ FormReferenceListControl: () => null }))
vi.mock('./FormTagsControl', () => ({ FormTagsControl: () => null }))
vi.mock('./widgets/widgetMap', () => ({
  // The task's own widgets draw nothing here; only testWidget is looked at.
  widgets: new Proxy({
    testWidget: (props: Record<string, unknown>) => {
      widgetProps.seen.push(props)
      return <div data-testid="widget">{unknownScalarText(props.value)}</div>
    },
  } as Record<string, unknown>, { get: (table, key: string) => table[key] ?? (() => null) }),
}))

function field(kind: ObjectKind, key: string): ObjectFieldSchema {
  const found = objectSchemas[kind].fields.find((candidate) => candidate.key === key)
  if (!found) throw new Error(`no field ${kind}.${key}`)
  return found
}

describe('formDictation', () => {
  it('mic guard', () => {
    for (const [kind, keys] of Object.entries(noMic)) {
      for (const key of keys) expect(formDictation(field(kind as ObjectKind, key)), `${kind}.${key}`).toBe(false)
    }
    expect(Object.values(noMic).flat()).toHaveLength(20)
    for (const [kind, key] of [['task', 'name'], ['paper', 'name'], ['transcript', 'name']] as const) expect(formDictation(field(kind, key)), `${kind}.${key}`).toBe(true)
    const plain = field('task', 'name')
    expect(formDictation({ ...plain, ui: { ...plain.ui, dictation: undefined } })).toBe(true)
    expect(formDictation({ ...plain, ui: { ...plain.ui, control: 'checkbox' } })).toBe(false)
    expect(formDictation({ ...plain, ui: { ...plain.ui, control: 'select' } })).toBe(false)
    expect(formDictation({ ...plain, ui: { ...plain.ui, control: 'date' } })).toBe(false)
  })

  it('a widget field draws its widget, lazily', () => {
    const name = field('task', 'name')
    const original = name.ui
    name.ui = { ...original, widget: 'testWidget', widgetFields: ['name', 'status'] }
    try {
      render(<ObjectFormFields kind="task" record={{ id: 'task_1' } as TaskRecord} draft={{ name: 'Draft name' }} disabled={false} onChange={() => undefined} />)
    } finally {
      name.ui = original
    }
    expect(screen.getByTestId('widget').textContent).toBe('Draft name')
    expect(widgetProps.seen[0]).toMatchObject({ kind: 'task', recordId: 'task_1', errorKey: 'task:task_1', fields: ['name', 'status'], error: '', disabled: false })
  })
})
