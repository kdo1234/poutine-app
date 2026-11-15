import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { loadingEmptyStateMessage, rawEmptyStateMessage, threeDotsMessage } from './emptyStatePrimitive.mjs'

// `poutine/empty-state-primitive` and `poutine/one-ellipsis` (#8, UI-1): the rules are wired
// into eslint.config.js; these fixtures exercise them directly.

const linter = new Linter({ configType: 'flat' })

function lint(code, rule) {
  return linter.verify(code, [{
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { poutine: poutinePlugin },
    rules: { [`poutine/${rule}`]: 'error' },
  }], 'fixture.tsx')
}

const emptyRule = (code) => lint(code, 'empty-state-primitive')
const ellipsisRule = (code) => lint(code, 'one-ellipsis')

describe('poutine/empty-state-primitive', () => {
  it('flags a raw dock-empty element and names EmptyState and UI-1', () => {
    const messages = emptyRule('const a = <p className="dock-empty">No rows</p>')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toBe(rawEmptyStateMessage)
    expect(messages[0].message).toMatch(/^UI-1/)
  })

  it('flags feature *-empty and *-empty-state classes in literals, cx() and templates', () => {
    expect(emptyRule('const a = <small className="browser-history-empty">No history</small>')).toHaveLength(1)
    expect(emptyRule('const a = <div className="browser-empty-state" role="note">x</div>')).toHaveLength(1)
    expect(emptyRule("const a = <td className={cx('cell', 'poutine-view-empty')}>x</td>")).toHaveLength(1)
    expect(emptyRule('const a = <p className={`list-filter-empty ${extra}`}>x</p>')).toHaveLength(1)
  })

  it('allows EmptyState with a feature class, a listbox empty option, is-empty and the primitive parts', () => {
    expect(emptyRule('const a = <EmptyState className="browser-history-empty">No history</EmptyState>')).toEqual([])
    expect(emptyRule('const a = <span className="dynamic-picker-option-empty" role="option">x</span>')).toEqual([])
    expect(emptyRule("const a = <div className={cx('chip-input', empty && 'is-empty')}>x</div>")).toEqual([])
    expect(emptyRule('const a = <p className="dock-empty-text">x</p>')).toEqual([])
  })

  it('flags an EmptyState that is a loading state', () => {
    const messages = emptyRule('const a = <EmptyState>Waiting for the workspace index</EmptyState>')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toBe(loadingEmptyStateMessage)
    expect(emptyRule("const a = <EmptyState>{'Loading rows…'}</EmptyState>")).toHaveLength(1)
    expect(emptyRule('const a = <EmptyState>No rows loaded</EmptyState>')).toEqual([])
  })
})

describe('poutine/one-ellipsis', () => {
  it('flags strings, templates and JSX text that end in a word and three dots', () => {
    const messages = ellipsisRule("const a = 'Loading...'")
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toBe(threeDotsMessage)
    expect(ellipsisRule('const a = `Connecting to ${peer}...`')).toHaveLength(1)
    expect(ellipsisRule('const a = <span>Deleting...</span>')).toHaveLength(1)
  })

  it('fixes the last three dots into the ellipsis character (the 46-empty-loading codemod)', () => {
    const fix = (code) => linter.verifyAndFix(code, [{
      files: ['**/*.tsx'],
      languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
      plugins: { poutine: poutinePlugin },
      rules: { 'poutine/one-ellipsis': 'error' },
    }], 'fixture.tsx').output
    expect(fix("const a = 'Loading...'")).toBe("const a = 'Loading…'")
    expect(fix('const a = `${title.slice(0, 5)}...`')).toBe('const a = `${title.slice(0, 5)}…`')
    expect(fix('const a = <span>Deleting...</span>')).toBe('const a = <span>Deleting…</span>')
  })

  it('allows the ellipsis character and three dots that do not end text', () => {
    expect(ellipsisRule("const a = 'Loading…'")).toEqual([])
    expect(ellipsisRule("const a = { ...rest }")).toEqual([])
    expect(ellipsisRule("const a = 'a...b'")).toEqual([])
    expect(ellipsisRule("const a = '...'")).toEqual([])
  })
})
