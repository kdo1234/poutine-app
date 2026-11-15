import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { utcDateKeyAllowlist, utcDateKeyMessage } from './localDateKeys.mjs'

// `poutine/no-utc-date-key` (STORE-5): fixtures exercise the rule directly;
// eslint.config.js wires it over src/ and electron/.

const linter = new Linter({ configType: 'flat' })

function lint(code) {
  return linter.verify(code, [{
    files: ['**/*.ts'],
    languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' },
    plugins: { poutine: poutinePlugin },
    rules: { 'poutine/no-utc-date-key': 'error' },
  }], 'fixture.ts')
}

describe('poutine/no-utc-date-key', () => {
  it('flags UTC day keys sliced from toISOString()', () => {
    expect(lint('const today = new Date().toISOString().slice(0, 10)')).toHaveLength(1)
    expect(lint('const day = date.toISOString().substring(0, 10)')).toHaveLength(1)
    expect(lint('const day = date.toISOString().substr(0, 10)')).toHaveLength(1)
    expect(lint("const [day] = date.toISOString().split('T')")).toHaveLength(1)
  })

  it('flags a stored timestamp field (a UTC instant) cut to its UTC day', () => {
    expect(lint('const day = note.createdAt.slice(0, 10)')).toHaveLength(1)
    expect(lint('const day = row?.updatedAt?.slice(0, 10)')).toHaveLength(1)
    expect(lint("const day = (schedule.lastRunAt ?? '').substring(0, 10)")).toHaveLength(1)
    expect(lint('const day = task.dueDate.slice(0, 10)')).toHaveLength(0)
    expect(lint('const head = report.createdAt.slice(0, 16)')).toHaveLength(0)
  })

  it('cites the principle ID in its message', () => {
    const [message] = lint('const today = new Date().toISOString().slice(0, 10)')
    expect(message.message).toBe(utcDateKeyMessage)
    expect(message.message).toMatch(/^STORE-5 /)
  })

  it('leaves full ISO timestamps and other slices alone', () => {
    expect(lint([
      'const updatedAt = new Date().toISOString()',
      'const minute = new Date().toISOString().slice(0, 16)',
      'const head = text.slice(0, 10)',
      "const parts = value.split('T')",
    ].join('\n'))).toHaveLength(0)
  })

  it('gives every allowlist entry a reason', () => {
    for (const reason of Object.values(utcDateKeyAllowlist)) expect(reason.length).toBeGreaterThan(20)
  })
})
