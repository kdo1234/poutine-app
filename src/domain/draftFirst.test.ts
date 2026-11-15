import { describe, expect, it } from 'vitest'
import { draftChildrenField, draftTouched } from './draftFirst'
import { createBlankObjectRecord } from './objectCreation'

const opened = createBlankObjectRecord('team', { id: 'team_abcd1234' })
const reader = (overrides: Record<string, unknown>) => (key: string, field: string, fallback: unknown) =>
  key === opened.id && field in overrides ? overrides[field] : fallback

describe('draftTouched', () => {
  it('a child or file added under the unsaved draft counts as an edit', () => {
    expect(draftTouched('team', opened, reader({ [draftChildrenField]: true }))).toBe(true)
  })

  it('untouched is false', () => {
    expect(draftTouched('team', opened, reader({}))).toBe(false)
  })
  it('a changed field is true', () => {
    expect(draftTouched('team', opened, reader({ name: 'Core' }))).toBe(true)
  })
  it('empty string and undefined and [] and false count as the same', () => {
    expect(draftTouched('team', opened, reader({ name: '', description: undefined, members: [] }))).toBe(false)
  })
  it('base fields are ignored', () => {
    expect(draftTouched('team', opened, reader({ pinned: true, archived: true, updatedAt: 'later' }))).toBe(false)
  })
  it('unpicked reference text is true', () => {
    expect(draftTouched('team', opened, reader({ membersInput: 'Al' }))).toBe(true)
  })
})
