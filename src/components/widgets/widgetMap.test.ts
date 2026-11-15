import { describe, expect, it } from 'vitest'
import { FORM_WIDGET_NAMES } from '../../../scripts/generate-kinds.mjs'
import { widgets } from './widgetMap'

describe('widgetMap', () => {
  it('every generator widget name has an entry, and the reverse', () => {
    expect([...FORM_WIDGET_NAMES].sort()).toEqual(Object.keys(widgets).sort())
  })

  it('entries are lazy', () => {
    for (const widget of Object.values(widgets)) expect((widget as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.lazy'))
  })
})
