import { describe, expect, it } from 'vitest'
import { aiFieldValueCap, aiMayWriteField, aiVisibleFields, chatWritableKinds } from './aiFieldPolicy'
import { chatToolByName } from './chatToolDefinitions'
import { writeArgumentError } from './chatToolApproval'
import { kindFieldPolicy } from './kindData'
import { objectKinds } from './objectKindConfig'
import { objectSchemas } from './objectSchemas'

describe('AI field policy (RULE-1, SEC-1)', () => {
  it('a machine field is refused unless its TOML sets aiWritable', () => {
    for (const kind of objectKinds) {
      for (const [key, policy] of Object.entries(kindFieldPolicy(kind))) {
        expect(aiMayWriteField(kind, key), `${kind}.${key}`).toBe(policy.aiWritable)
        if (policy.writer === 'machine' && !policy.aiWritable) expect(aiMayWriteField(kind, key)).toBe(false)
      }
    }
  })

  it('chat can\'t write routine, report or Learn kinds', () => {
    expect(objectKinds.filter((kind) => !chatWritableKinds.includes(kind)).sort()).toEqual(['learnday', 'learnpack', 'report', 'routine', 'study'])
  })

  it('a field a chat tool may write is a field of the kind schema', () => {
    for (const kind of objectKinds) {
      const keys = new Set(objectSchemas[kind].fields.map((field) => field.key))
      for (const key of Object.keys(kindFieldPolicy(kind))) {
        if (aiMayWriteField(kind, key)) expect(keys.has(key), `${kind}.${key}`).toBe(true)
      }
    }
    expect(writeArgumentError(chatToolByName('update_object')!, { id: 'task_a', fields: { noSuchField: 'x' } })).toBe('noSuchField cannot be set by a chat tool')
  })

  it('a field the kind has no policy for is refused (fail closed)', () => {
    expect(aiMayWriteField('task', 'noSuchField')).toBe(false)
  })

  it('a routine\'s runRequestedAt is saved from the panel (user) but no chat tool sets it', () => {
    expect(kindFieldPolicy('routine').runRequestedAt).toMatchObject({ writer: 'user', aiWritable: false })
    expect(aiMayWriteField('routine', 'runRequestedAt')).toBe(false)
    expect(writeArgumentError(chatToolByName('update_object')!, { id: 'routine_a', fields: { runRequestedAt: '2026-01-01T00:00:00.000Z' } })).not.toBeNull()
  })

  it('paper\'s taskId, participants and rows are refused', () => {
    const update = chatToolByName('update_object')!
    for (const key of ['taskId', 'participants', 'rows']) {
      expect(aiMayWriteField('paper', key)).toBe(false)
      expect(writeArgumentError(update, { id: 'paper_a', fields: { [key]: [] } })).toBe(`${key} cannot be set by a chat tool`)
    }
  })

  it('a person\'s contact fields can be written', () => {
    const update = chatToolByName('update_object')!
    for (const key of ['emails', 'primaryEmail', 'phones', 'organization', 'jobTitle']) {
      expect(aiMayWriteField('person', key), key).toBe(true)
      expect(writeArgumentError(update, { id: 'person_a', fields: { [key]: 'x' } }), key).toBeNull()
    }
  })

  it('read_object shows a person\'s emails, phones, organization and job title', () => {
    const { fields } = aiVisibleFields('person', {
      id: 'person_a', emails: ['a@x.org'], phones: ['1'], organization: 'Org', jobTitle: 'Eng',
      primaryEmail: 'a@x.org', mergedIds: ['person_b'], external: true,
    })
    expect(Object.keys(fields)).toEqual(expect.arrayContaining(['emails', 'phones', 'organization', 'jobTitle']))
    for (const hidden of ['primaryEmail', 'mergedIds', 'external']) expect(fields).not.toHaveProperty(hidden)
  })

  it('read_object hides timestamps, paper rows and transcript suggestions', () => {
    const paper = aiVisibleFields('paper', { createdAt: 'a', updatedAt: 'b', rows: [{ id: 'row_1' }], name: 'P' }).fields
    expect(paper).toEqual({ name: 'P' })
    expect(paper).not.toHaveProperty('createdAt')
    expect(paper).not.toHaveProperty('updatedAt')
    expect(paper).not.toHaveProperty('rows')
    expect(aiVisibleFields('transcript', { taskSuggestions: [{ id: 's' }] }).fields).not.toHaveProperty('taskSuggestions')
  })

  it('a large value is omitted by name, not cut', () => {
    const result = aiVisibleFields('routine', { prompt: 'x'.repeat(aiFieldValueCap + 1), cron: '0 5 * * *' })
    expect(result.omittedFields).toEqual(['prompt'])
    expect(result.fields).toEqual({ cron: '0 5 * * *' })
  })
})
