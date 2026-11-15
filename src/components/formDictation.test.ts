import { describe, expect, it } from 'vitest'
import { objectSchemas } from '../domain/objectSchemas'
import { formDictation } from './formDictation'

const fields = objectSchemas.task.fields

describe('formDictation', () => {
  it('offers dictation only on plain text and textarea fields', () => {
    const offered = fields.filter(formDictation)
    expect(offered.length).toBeGreaterThan(0)
    for (const field of offered) {
      expect(['text', 'textarea']).toContain(field.ui.control)
      expect(field.format).toBeFalsy()
      expect(field.ui.dictation).not.toBe(false)
    }
    expect(fields.filter((field) => !formDictation(field)).length).toBeGreaterThan(0)
  })
})
