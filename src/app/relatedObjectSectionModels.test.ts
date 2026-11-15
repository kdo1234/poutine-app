// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { relatedObjectSectionModel, relatedSectionConfigFor } from './relatedObjectSectionModels'
import { objectKindRelatedSection } from '../domain/objectKindConfig'

describe('relatedSectionConfigFor', () => {
  it('looks up related-section config by related kind instead of array position', () => {
    const configs = [
      objectKindRelatedSection('note'),
      objectKindRelatedSection('task'),
      objectKindRelatedSection('transcript'),
    ]

    expect(relatedSectionConfigFor(configs, 'task')).toEqual(objectKindRelatedSection('task'))
    expect(relatedSectionConfigFor(configs, 'transcript')).toEqual(objectKindRelatedSection('transcript'))
  })

  it('fails clearly when a panel requests an unregistered related section', () => {
    expect(() => relatedSectionConfigFor([objectKindRelatedSection('note')], 'task')).toThrow(
      'Missing related-section config for task.',
    )
  })
})

describe('relatedObjectSectionModel rows (READ-1)', () => {
  it('carries the read-model rows of its records to the section', () => {
    const rows = [{ id: 'note_a', title: 'Launch' }] as never
    const model = relatedObjectSectionModel({ config: objectKindRelatedSection('note'), label: 'Notes', heading: 'Notes', records: [{ id: 'note_a' } as never], rows })
    expect(model.rows).toEqual([{ id: 'note_a', title: 'Launch' }])
  })
})
