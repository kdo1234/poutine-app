import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseWorkspaceObjectForKind, serializeWorkspaceObjectForSave } from '../objectYaml'
import { coupledFields, editableGoldenFields, fieldsOf, goldenKinds, goldenPath, goldenRecord, sampleValue } from './goldenSamples'

// Plan 59 (card A2-1): the byte-level baseline of every kind's file. `CFG_GOLDEN_UPDATE=1 npx vitest run <this file>` rewrites the
// golden files; a golden file changes only in a commit with a `Snapshot-Change:` trailer (scripts/dev/cfg-proof.mjs).
const update = process.env.CFG_GOLDEN_UPDATE === '1'

describe.each(goldenKinds)('golden round trip: %s', (kind) => {
  const sample = goldenRecord(kind)
  const text = serializeWorkspaceObjectForSave(kind, sample, { preserveUnknownFrom: null }).text

  it('writes the committed golden file, byte for byte', () => {
    if (update) {
      mkdirSync(dirname(goldenPath(kind)), { recursive: true })
      writeFileSync(goldenPath(kind), text)
    }
    expect(text).toBe(readFileSync(goldenPath(kind), 'utf8'))
  })

  it('reads the golden file back to the sample and writes the same bytes again', () => {
    const golden = readFileSync(goldenPath(kind), 'utf8')
    const read = parseWorkspaceObjectForKind(golden, kind)
    expect(read.invalidFields).toBeUndefined()
    expect(fieldsOf(read)).toEqual(fieldsOf(sample))
    expect(serializeWorkspaceObjectForSave(kind, read, { preserveUnknownFrom: golden }).text).toBe(golden)
  })

  it.each(editableGoldenFields(kind).map((field) => field.key))('an edit of %s alone is written and read back, and the other fields keep their values', (key) => {
    const golden = readFileSync(goldenPath(kind), 'utf8')
    const field = editableGoldenFields(kind).find((candidate) => candidate.key === key)
    if (!field) throw new Error(`no field ${key}`)
    const edited = goldenRecord(kind, { [key]: sampleValue(kind, field, 'b') })
    const saved = serializeWorkspaceObjectForSave(kind, edited, { preserveUnknownFrom: golden }).text
    const back = fieldsOf(parseWorkspaceObjectForKind(saved, kind))
    const was = fieldsOf(sample)
    const now = fieldsOf(edited)
    expect(back[key]).toEqual(now[key])
    const coupled = new Set(coupledFields[`${kind}.${key}`] ?? [])
    for (const other of Object.keys(was)) {
      if (other === key || coupled.has(other)) continue
      expect(back[other], `${kind}.${other} after editing ${key}`).toEqual(was[other])
    }
  })
})
