import { describe, expect, it } from 'vitest'
import mergeCases from '../../shared/contracts/merge/cases.json' with { type: 'json' }
import fileCases from '../../shared/contracts/merge/files.json' with { type: 'json' }
import { kindMergePolicies } from './mergePolicy.generated'
import { kindMergePolicy, mergeObjectFields, parseTimestampMillis } from './objectThreeWayMerge'
import { contractJson } from '../test/contractJson'
import { objectSchemas, type ObjectSchema } from './objectSchemas'
import { asWrittenTomlTypes, parseTomlDocument, serializeWorkspaceObject, splitTomlFrontmatter } from './objectYaml'
import type { ObjectKind, WorkspaceObject } from './types'
import { mergeVaultFile, readVaultObjectFields } from './vaultFileMerge'
import { at } from '../test/at';

// The ONE merge engine against shared/contracts/merge/*.json. The Swift sync resolver runs the
// same files through the JavaScriptCore bundle of this engine (PoutineGitCore
// MergeContractTests), which proves the bridge; the policy is generated from
// shared/poutine-rules/rules/merge.yaml.

type MergeCase = {
  name: string
  kind: string
  path: string
  base: string[]
  ours: string[]
  theirs: string[]
  /** Placeholders in base/ours/theirs lines expanded to `text` repeated `times` (large-value cases). */
  expand?: Record<string, { text: string; times: number }>
  expected: {
    merged?: Record<string, unknown>
    conflicts?: string[]
    /** The merged file mergeVaultFile writes (ours/theirs as given, and swapped). */
    rendered?: string[]
  }
}

function expandLines(testCase: MergeCase, lines: readonly string[]) {
  const expansions = Object.entries(testCase.expand ?? {})
  return lines.map((line) => expansions.reduce((text, [placeholder, { text: unit, times }]) => text.split(placeholder).join(unit.repeat(times)), line))
}

/** A side's fields as the engine reads them: typed as the writer writes them (asWrittenTomlTypes). */
function parseDocument(kind: string, path: string, lines: readonly string[]) {
  const text = lines.length > 0 ? `${lines.join('\n')}\n` : ''
  const frontmatter = path.endsWith('.md') ? splitTomlFrontmatter(text) : null
  if (!frontmatter) return asWrittenTomlTypes(parseTomlDocument(text) as Record<string, unknown>)
  const fields = asWrittenTomlTypes(parseTomlDocument(frontmatter.frontmatter) as Record<string, unknown>)
  const bodyField = kindMergePolicy(kind).bodyField
  if (!bodyField) throw new Error(`${kind} has no body field`)
  return { ...fields, [bodyField]: frontmatter.body.replace(/\s+$/u, '') }
}

/** A merged object as the TS writer writes it to disk (serializeWorkspaceObject), read back
 *  with the TS reader: the save boundary's real round trip. Fields the schema doesn't declare
 *  reach disk through `preserveUnknownFrom` (the file on disk), so only declared ones are compared. */
function writtenAndReadBack(kind: string, path: string, merged: Record<string, unknown>) {
  const text = serializeWorkspaceObject(kind as ObjectKind, merged as unknown as WorkspaceObject, { preserveUnknownFrom: null })
  return flatten(parseDocument(kind, path, text.replace(/\n$/u, '').split('\n')))
}

function declaredKey(kind: string, key: string) {
  const schema = objectSchemas[kind as ObjectKind] as ObjectSchema
  const head = key.split('.')[0]
  return head !== 'format' && (schema.fields.some((field) => field.key === head) || schema.bodyField === head)
}

/** A declared clock field reads back as the same instant (the writer canonicalizes its text). */
function readBackValue(kind: string, key: string, value: unknown, written: unknown) {
  const type = (objectSchemas[kind as ObjectKind] as ObjectSchema).fields.find((field) => field.key === key)?.type
  if ((type === 'datetime' || type === 'date') && typeof value === 'string' && typeof written === 'string'
    && parseTimestampMillis(value) !== null && parseTimestampMillis(value) === parseTimestampMillis(written)) return value
  return written
}

/** Exact equality of decoded values in the vectors' JSON form: strings scalar by scalar, never
 *  by Unicode equivalence; a row's keys in any order. A date's type is pinned by `rendered`. */
function exactly(value: unknown) {
  return contractJson(value)
}

function flatten(fields: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, value]) => (
    value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
      ? Object.entries(flatten(value as Record<string, unknown>, `${prefix}${key}.`))
      : [[`${prefix}${key}`, value]]
  )))
}

function sortedEntries(fields: Record<string, unknown>) {
  return Object.entries(fields).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
}

describe('shared merge vectors (shared/contracts/merge/cases.json)', () => {
  const cases = mergeCases.cases as MergeCase[]

  it('covers every strategy and both outcomes', () => {
    expect(cases.length).toBeGreaterThanOrEqual(70)
    expect(cases.some((testCase) => testCase.expected.conflicts)).toBe(true)
    for (const prefix of ['scalar', 'text', 'set', 'latest', 'earliest', 'clock group', 'unknown field', 'delete', 'fields', 'unicode', 'default', 'crlf', 'rows']) {
      expect(cases.some((testCase) => testCase.name.startsWith(prefix)), prefix).toBe(true)
    }
  })

  for (const testCase of cases) {
    it(testCase.name, () => {
      const policy = kindMergePolicy(testCase.kind)
      expect(policy).toBe(kindMergePolicies[testCase.kind])
      const base = parseDocument(testCase.kind, testCase.path, expandLines(testCase, testCase.base))
      const ours = parseDocument(testCase.kind, testCase.path, expandLines(testCase, testCase.ours))
      const theirs = parseDocument(testCase.kind, testCase.path, expandLines(testCase, testCase.theirs))
      for (const [label, left, right] of [['ours/theirs', ours, theirs], ['swapped', theirs, ours]] as const) {
        const result = mergeObjectFields(policy, base, left, right)
        if (testCase.expected.conflicts) {
          expect(result.conflicts, label).toEqual(testCase.expected.conflicts)
        } else {
          expect(result.conflicts, label).toEqual([])
          const expected = testCase.expected.merged ?? {}
          expect(exactly(sortedEntries(flatten(result.merged))), label).toBe(exactly(sortedEntries(expected)))
          // Reparse what the TS writer writes for the merge, with the real reader.
          const readBack = writtenAndReadBack(testCase.kind, testCase.path, result.merged)
          for (const [key, value] of Object.entries(expected)) {
            if (declaredKey(testCase.kind, key)) expect(exactly(readBackValue(testCase.kind, key, value, readBack[key])), `${label}: ${key} read back`).toBe(exactly(value))
          }
        }
      }
      if (testCase.expected.rendered) {
        // The pinned merged bytes, read by the real reader, hold exactly the merged fields.
        expect(exactly(sortedEntries(flatten(parseDocument(testCase.kind, testCase.path, testCase.expected.rendered.slice(0, -1)))))).toBe(exactly(sortedEntries(testCase.expected.merged ?? {})))
      }
    })

    it(`${testCase.name} (vault file)`, () => {
      const text = (lines: readonly string[]) => (lines.length > 0 ? `${expandLines(testCase, lines).join('\n')}\n` : '')
      const base = testCase.base.length > 0 ? text(testCase.base) : null
      const results = [
        mergeVaultFile({ path: testCase.path, base, ours: text(testCase.ours), theirs: text(testCase.theirs) }),
        mergeVaultFile({ path: testCase.path, base, ours: text(testCase.theirs), theirs: text(testCase.ours) }),
      ]
      for (const [label, result] of [['ours/theirs', at(results, 0)], ['swapped', at(results, 1)]] as const) {
        if (testCase.expected.conflicts) {
          expect(result.status, label).toBe('conflict')
          if (result.status === 'conflict') expect(result.fields.map((field) => field.field).sort(), label).toEqual([...testCase.expected.conflicts].sort())
          continue
        }
        expect(result.status, `${label}: ${result.status === 'conflict' ? result.reason : ''}`).toBe('merged')
        if (result.status !== 'merged') continue
        // The file mergeVaultFile writes, read back with the real reader: every field exactly.
        expect(exactly(sortedEntries(readVaultObjectFields(testCase.path, result.text))), label).toBe(exactly(sortedEntries(testCase.expected.merged ?? {})))
        if (testCase.expected.rendered) expect(result.text, label).toBe(testCase.expected.rendered.join('\n'))
      }
      // Both devices write the same bytes.
      const [first, second] = [at(results, 0), at(results, 1)]
      if (first.status === 'merged' && second.status === 'merged') expect(second.text).toBe(first.text)
    })
  }
})

describe('shared non-object file merge vectors (shared/contracts/merge/files.json)', () => {
  type FileCase = { name: string; path: string; base: string[] | null; ours: string[]; theirs: string[]; crlf?: 'ours' | 'theirs'; expected: { text?: string[]; conflict?: boolean } }
  const text = (lines: readonly string[], crlf = false) => `${lines.join(crlf ? '\r\n' : '\n')}${crlf ? '\r\n' : '\n'}`
  for (const testCase of fileCases.cases as FileCase[]) {
    it(testCase.name, () => {
      const base = testCase.base ? text(testCase.base) : null
      const ours = text(testCase.ours, testCase.crlf === 'ours')
      const theirs = text(testCase.theirs, testCase.crlf === 'theirs')
      for (const result of [mergeVaultFile({ path: testCase.path, base, ours, theirs }), mergeVaultFile({ path: testCase.path, base, ours: theirs, theirs: ours })]) {
        if (testCase.expected.conflict) {
          expect(result).toMatchObject({ status: 'conflict', wholeFile: true })
        } else {
          expect(result).toEqual({ status: 'merged', text: text(testCase.expected.text ?? []) })
        }
      }
    })
  }
})

describe('generated merge policy', () => {
  it('gives every declared field of every kind a strategy (tables merge key by key)', () => {
    for (const schema of Object.values(objectSchemas) as ObjectSchema[]) {
      const policy = at(kindMergePolicies, schema.kind)
      expect(policy, schema.kind).toBeDefined()
      for (const field of schema.fields) {
        if (field.type === 'table') continue
        expect(policy.fields[field.key], `${schema.kind}.${field.key}`).toBeDefined()
      }
      expect(policy.fields.updatedAt).toBe('latest')
      expect(policy.fields.createdAt).toBe('earliest')
      expect(policy.bodyField).toBe(schema.markdownDocument ? schema.bodyField ?? null : null)
    }
  })
})
