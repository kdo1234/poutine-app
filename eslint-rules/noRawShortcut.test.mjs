import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { rawShortcutKeyTestMessage, rawShortcutLiteralMessage } from './noRawShortcut.mjs'

// `poutine/no-raw-shortcut` (S1): every binding comes from the shortcuts registry. The rule is wired
// into eslint.config.js for src/ and electron/; these fixtures exercise it directly.

const linter = new Linter({ configType: 'flat' })

function lint(code) {
  return linter.verify(code, [{
    files: ['**/*.ts'],
    languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' },
    plugins: { poutine: poutinePlugin },
    rules: { 'poutine/no-raw-shortcut': 'error' },
  }], 'fixture.ts').map((message) => message.message)
}

describe('poutine/no-raw-shortcut', () => {
  it('flags both violations of a real fixture file, so removing either check fails here', () => {
    const source = readFileSync(join(__dirname, 'fixtures/rawShortcut.fixture.txt'), 'utf8')
    expect(lint(source)).toEqual([rawShortcutLiteralMessage, rawShortcutKeyTestMessage])
  })

  it('flags an accelerator string with Command or Control, in a literal or a template', () => {
    expect(lint("const item = { accelerator: 'CommandOrControl+Shift+W' }")).toEqual([rawShortcutLiteralMessage])
    expect(lint('const hint = `Control+Tab`')).toEqual([rawShortcutLiteralMessage])
    expect(lint("matches('Alt+CommandOrControl+2')")).toEqual([rawShortcutLiteralMessage])
  })

  it('flags an event.key letter tested together with metaKey or ctrlKey', () => {
    expect(lint("if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') undo()")).toEqual([rawShortcutKeyTestMessage])
    expect(lint("const hit = event.metaKey && !event.shiftKey && event.key === 'k'")).toEqual([rawShortcutKeyTestMessage])
  })

  it('passes in-widget keys, a negated modifier and words that only start like a modifier', () => {
    expect(lint("const aria = `Alt+${direction}`")).toEqual([])
    expect(lint("if (event.key === 'Escape') close()")).toEqual([])
    expect(lint("if (!event.metaKey && event.key === 'a') pick()")).toEqual([])
    expect(lint("if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.key === ' ') return false")).toEqual([])
    expect(lint("const label = 'Control panel'")).toEqual([])
    expect(lint("const label = 'Shift+Enter makes a new line'")).toEqual([])
  })
})
