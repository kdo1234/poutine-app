import { describe, expect, it } from 'vitest'
import { fieldsOf, goldenKinds, goldenRecord, schemaOf } from './golden/goldenSamples'
import { createBlankObjectRecord } from './objectCreation'
import { missingRequiredFieldKeys } from './objectSchemas'
import {
  parseWorkspaceObject,
  parseWorkspaceObjectForKind,
  serializeWorkspaceObject,
  serializeWorkspaceObjectForSave,
  UnparseableVaultFileError,
} from './objectYaml'
import type { ObjectKind, WorkspaceObject } from './types'
import { mergeVaultFile } from './vaultFileMerge'

// "Required fields should actually be required". A file with no value for one is
// refused on load, merge and index, naming the file, and never dropped quietly or overwritten.

const requiredKeys = (kind: ObjectKind) => missingRequiredFieldKeys(schemaOf(kind), {}).filter((key) => key !== 'id')

const goldenText = (kind: ObjectKind, edits: Record<string, unknown> = {}) => serializeWorkspaceObjectForSave(kind, goldenRecord(kind, edits), { preserveUnknownFrom: null }).text

/** `text` without the top-level line of `key`. */
function without(text: string, key: string) {
  const line = new RegExp(`^${key} = .*\\n`, 'mu')
  expect(text).toMatch(line)
  return text.replace(line, '')
}

function withValue(text: string, key: string, value: string) {
  return text.replace(new RegExp(`^${key} = .*$`, 'mu'), `${key} = ${value}`)
}

describe('the required fields of the five kinds the form already asked for', () => {
  it.each([['team', 'name'], ['study', 'slug'], ['learnday', 'date'], ['learnpack', 'packId'], ['card', 'front']] as const)('%s needs %s', (kind, key) => {
    expect(requiredKeys(kind)).toContain(key)
    expect(() => serializeWorkspaceObject(kind, createBlankObjectRecord(kind), { preserveUnknownFrom: null })).toThrow(`Missing required field: ${kind}.${key}`)
  })
})

describe('reading a file with no value for a required field', () => {
  const cases = goldenKinds.flatMap((kind) => requiredKeys(kind).map((key) => [kind, key] as const))

  it.each(cases)('%s without %s is refused, naming the field, by both readers', (kind, key) => {
    const text = without(goldenText(kind), key)
    const refused = new RegExp(`file has no value for its required field.*\\b${key}\\b`, 'u')
    expect(() => parseWorkspaceObjectForKind(text, kind)).toThrow(refused)
    expect(() => parseWorkspaceObject(text)).toThrow(refused)
  })

  it.each(['""', '"   "'])('a blank value (%s) is no value', (value) => {
    expect(() => parseWorkspaceObject(withValue(goldenText('team'), 'name', value))).toThrow('This team file has no value for its required field name.')
  })

  it('names every missing field in one message', () => {
    expect(() => parseWorkspaceObject(without(without(goldenText('team'), 'name'), 'updatedAt'))).toThrow('This team file has no value for its required fields updatedAt, name.')
  })

  it('a required field out of shape, with a value in the file, still reads (FR33)', () => {
    const read = parseWorkspaceObject(withValue(goldenText('routine'), 'writeApproval', '"sometimes"'))
    expect(read.invalidFields?.writeApproval?.message).toBeTruthy()
  })
})

describe('a save over a file with no value for a required field', () => {
  it('is refused as a file that does not parse, so the save boundary never overwrites it', () => {
    const raw = without(goldenText('study'), 'slug')
    const inApp = goldenRecord('study') as WorkspaceObject
    expect(() => serializeWorkspaceObjectForSave('study', inApp, { preserveUnknownFrom: raw })).toThrow(UnparseableVaultFileError)
    expect(() => serializeWorkspaceObjectForSave('study', inApp, { preserveUnknownFrom: raw })).toThrow(/slug/u)
  })

  it('a file of another format is still replaced as before (the format decides whose file it is)', () => {
    const raw = 'format = "poutine.task.v1"\nid = "task_x"\n'
    expect(serializeWorkspaceObjectForSave('study', goldenRecord('study'), { preserveUnknownFrom: raw }).text).toContain('poutine.study.v1')
  })
})

describe('merging when the result would have no value for a required field', () => {
  const path = (kind: ObjectKind) => `${kind}/${String(fieldsOf(goldenRecord(kind)).id)}.${schemaOf(kind).markdownDocument ? 'md' : 'toml'}`

  function expectWholeFileConflict(kind: ObjectKind, base: string | null, ours: string, theirs: string, field: string) {
    for (const [left, right] of [[ours, theirs], [theirs, ours]] as const) {
      const result = mergeVaultFile({ path: path(kind), base, ours: left, theirs: right })
      expect(result).toMatchObject({ status: 'conflict', wholeFile: true, partial: null, fields: [] })
      if (result.status === 'conflict') expect(result.reason).toContain(field)
    }
  }

  it('one side removed it: the whole file is the conflict, whichever side is ours', () => {
    const text = goldenText('study')
    expectWholeFileConflict('study', text, withValue(text, 'updatedAt', '2026-11-02T10:00:00.000Z'), without(text, 'slug'), 'slug')
  })

  it('no side has it: the whole file is the conflict', () => {
    const text = without(goldenText('team'), 'name')
    expectWholeFileConflict('team', text, withValue(text, 'updatedAt', '2026-11-02T10:00:00.000Z'), withValue(text, 'updatedAt', '2026-11-02T11:00:00.000Z'), 'name')
  })

  it('both created it with no base and neither has it: the whole file is the conflict', () => {
    const text = without(goldenText('card'), 'front')
    expectWholeFileConflict('card', null, text, withValue(text, 'updatedAt', '2026-11-02T11:00:00.000Z'), 'front')
  })

  it('one side restores it over a base without it: the merge has it, so it merges', () => {
    const text = goldenText('team')
    const result = mergeVaultFile({ path: path('team'), base: without(text, 'name'), ours: text, theirs: without(text, 'name') })
    expect(result.status).toBe('merged')
  })

  it('a kind this build does not know is not checked', () => {
    const gadget = (size: number) => `format = "poutine.gadget.v3"\nid = "gadget_1"\nsize = ${size}\n`
    expect(mergeVaultFile({ path: 'gadget/gadget_1.toml', base: gadget(1), ours: gadget(2), theirs: gadget(1) }).status).toBe('merged')
  })
})
