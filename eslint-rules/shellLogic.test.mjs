import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { shellLogicFiles, shellLogicRuleEntries } from './shellLogic.mjs'

// APP-1 shell-logic selectors (wired into eslint.config.js for the files in shellLogicFiles):
// exercised here against small fixtures.

const linter = new Linter()

function lint(code) {
  return linter.verify(code, {
    languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module' },
    rules: { 'no-restricted-syntax': ['error', ...shellLogicRuleEntries] },
  })
}

describe('APP-1 shell logic selectors', () => {
  it('flags string manipulation', () => {
    expect(lint("const name = model.model.split('/').pop()")).toHaveLength(1)
    expect(lint('const a = text.trim()')).toHaveLength(1)
    expect(lint("const b = label.replace(/x/u, '')")).toHaveLength(1)
    expect(lint('const c = name.toLowerCase()')).toHaveLength(1)
  })

  it('flags an array literal of three or more string constants, naming APP-1', () => {
    const messages = lint("const remote = ['anthropic', 'openai', 'azure']")
    expect(messages.length).toBeGreaterThan(0)
    expect(messages[0].message).toMatch(/^APP-1 /)
  })

  it('flags parseDueDate when it handles strings', () => {
    const cases = [
      "function parseDueDate(text) { return /^\\d{4}-\\d{2}-\\d{2}$/.test(text) ? new Date(text) : null }",
      "function parseDueDate(text) { return text.substring(0, 10) + 'T00:00:00' }",
      'function parseDueDate(text) { return `${text}T12:00:00` }',
      'function parseDueDate(text) { return Date.parse(text) }',
    ]
    for (const code of cases) {
      const messages = lint(code)
      expect(messages.length, code).toBeGreaterThan(0)
      expect(messages[0].message).toMatch(/^APP-1 /)
    }
  })

  it('leaves composition alone', () => {
    expect(lint([
      "const pair = ['a', 'b']",
      'const mixed = [one, two, three]',
      "const ids = [first, 'b', 'c']",
      'const next = items.filter(Boolean).map((item) => item.id)',
      'const set = new Set([activeId, ...otherIds])',
      'const navigationKey = `${focusedWorkspacePanelId}|${workspacePanels.length}`',
      'const open = items.includes(id) || items.slice(0, 3).indexOf(id) >= 0',
      'function parseDueDate(text) { return parseDueDateInDomain(text) }',
      'const now = new Date()',
    ].join('\n'))).toHaveLength(0)
  })

  it('applies to the shell files only', () => {
    expect(shellLogicFiles).toEqual(['src/App.tsx', 'src/app/AppShellInner.tsx'])
  })
})
