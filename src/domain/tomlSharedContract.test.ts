import { describe, expect, it } from 'vitest'
import multiline from '../../shared/contracts/toml/multiline-strings.json' with { type: 'json' }
import timestamps from '../../shared/contracts/toml/timestamp-order.json' with { type: 'json' }
import basicStrings from '../../shared/contracts/toml/basic-strings.json' with { type: 'json' }
import parseShapes from '../../shared/contracts/toml/parse-shapes.json' with { type: 'json' }
import inboxProject from '../../shared/contracts/inbox-project.json' with { type: 'json' }
import { inboxProjectId, inboxProjectName, inboxProjectRecord } from './inboxProject'
import { parseTomlDocument, serializeTomlDocument } from './objectYaml'
import { canonicalJson, compareTimestamps, parseTimestampMillis } from './objectThreeWayMerge'
import { parseSpecToml, readTomlTopFields, tomlBasicString, tomlEscapedBasicString, tomlFieldInstant, tomlFieldString, tomlFieldStrings } from './tomlReader'
import { contractJson } from '../test/contractJson'
import { mergeVaultFile } from './vaultFileMerge'

// TS half of shared/contracts/toml/*.json; Swift runs the same cases through the JavaScriptCore
// bundle of the same reader and engine (PoutineGitCore MergeContractTests, TomlMultilineMergeTests).

describe('shared TOML multi-line string vectors', () => {
  for (const testCase of multiline.cases) {
    it(`writes and reads: ${testCase.name}`, () => {
      const text = serializeTomlDocument('project', { format: 'poutine.project.v1', id: 'project_x', description: testCase.value })
      expect(text).toContain(`description = ${testCase.encoded}\n`)
      expect(parseTomlDocument(text).description).toBe(testCase.value)
    })
  }
})

describe('shared TOML timestamp order vectors', () => {
  // The TS merge engine's own clock parser and order (objectThreeWayMerge), not Date.parse:
  // the vectors pin what the engines decide, so they must run the engine's code.
  const unquoted = (value: string) => value.replace(/^"(.*)"$/u, '$1')
  for (const testCase of timestamps.cases) {
    it(testCase.name, () => {
      const left = parseTimestampMillis(unquoted(testCase.left))
      const right = parseTimestampMillis(unquoted(testCase.right))
      expect(left).not.toBeNull()
      expect(right).not.toBeNull()
      expect(Math.sign(left! - right!)).toBe(testCase.order)
      if (testCase.order !== 0) expect(Math.sign(compareTimestamps(unquoted(testCase.left), unquoted(testCase.right)))).toBe(testCase.order)
    })
  }
})

describe('shared TOML basic string vectors', () => {
  for (const testCase of basicStrings.cases) {
    it(testCase.name, () => {
      // TS's basic-string writer (objectYaml tomlString) is JSON.stringify; a value with a
      // newline is written as a multi-line string instead, but Swift's basic form must
      // still read back to the same value.
      expect(JSON.stringify(testCase.value)).toBe(testCase.encoded)
      if (!testCase.value.includes('\n')) {
        const text = serializeTomlDocument('project', { format: 'poutine.project.v1', id: 'project_x', name: testCase.value })
        expect(text).toContain(`name = ${testCase.encoded}\n`)
      }
      expect(parseTomlDocument(`name = ${testCase.encoded}\n`).name).toBe(testCase.value)
    })
  }
})

describe('shared Inbox project fixture', () => {
  it('matches inboxProjectRecord', () => {
    expect(inboxProject.id).toBe(inboxProjectId)
    expect(inboxProject.name).toBe(inboxProjectName)
    const record = inboxProjectRecord('2026-10-12T00:00:00.000Z') as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(inboxProject.fields)) expect(record[key], key).toEqual(value)
  })
})

describe('TOML top-level field reads (the native capture reader)', () => {
  const checkedPrefixes = ['string', 'array: mixed', 'comment']
  for (const testCase of parseShapes.cases) {
    if (!checkedPrefixes.some((prefix) => testCase.name.startsWith(prefix))) continue
    it(testCase.name, () => {
      const text = `${testCase.toml.join('\n')}\n`
      for (const [key, value] of Object.entries(testCase.expected as Record<string, unknown>)) {
        if (typeof value === 'string') expect(tomlFieldString(key, text), key).toBe(value)
        else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) expect(tomlFieldStrings(key, text), key).toEqual(value)
      }
    })
  }

  it('reads basic and multi-line strings back, and stops at the first table', () => {
    for (const testCase of basicStrings.cases) {
      expect(tomlBasicString(testCase.value), testCase.name).toBe(testCase.encoded)
      expect(tomlEscapedBasicString(testCase.value), testCase.name).toBe(testCase.encoded.slice(1, -1))
      expect(tomlFieldString('k', `a = 1\nk = ${testCase.encoded}\nz = "after"\n`), testCase.name).toBe(testCase.value)
    }
    for (const testCase of multiline.cases) {
      const text = `a = 1\nk = ${testCase.encoded}\nz = "after"\n`
      expect(tomlFieldString('k', text), testCase.name).toBe(testCase.value)
      expect(tomlFieldString('z', text), testCase.name).toBe('after')
    }
    const quoted = 'format = "poutine.project.v1"\nname = "A \\"q\\" B" # a comment\nlayout = \'freeform\'\n[[rows]]\nname = "not top level"\n'
    expect(tomlFieldString('name', quoted)).toBe('A "q" B')
    expect(tomlFieldString('layout', quoted)).toBe('freeform')
    expect(readTomlTopFields(quoted).rows).toBeUndefined()
  })

  it('reads an instant from a whole-second or millisecond timestamp, not a date', () => {
    expect(tomlFieldInstant('2026-10-01T09:00:00Z')).toBe(tomlFieldInstant('2026-10-01T09:00:00.000Z'))
    expect(tomlFieldInstant('2026-10-01T09:00:00Z')).not.toBeNull()
    expect(tomlFieldInstant('2026-10-01')).toBeNull()
    expect(tomlFieldInstant('2026-10-01T10:00:00+02:00')).toBe(Date.parse('2026-10-01T08:00:00Z'))
  })
})

describe('shared TOML parse-shape vectors (toml-test valid categories)', () => {
  for (const testCase of parseShapes.cases) {
    it(testCase.name, () => {
      const text = `${testCase.toml.join('\n')}\n`
      const read = parseSpecToml(text)
      expect(contractJson(read)).toBe(contractJson(testCase.expected))
      // The merge engine writes it back (a file of no known kind: every key) and reads the same
      // values of the same types (a date stays bare, a string quoted).
      const merged = mergeVaultFile({ path: 'shapes/shape.toml', base: text, ours: text, theirs: text })
      expect(merged.status).toBe('merged')
      if (merged.status === 'merged') expect(canonicalJson(parseSpecToml(merged.text))).toBe(canonicalJson(read))
    })
  }
})
