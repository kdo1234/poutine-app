import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'

// `poutine/no-raw-form-control` (docs/ui-component-strategy.md "Atom Controls", UI-1):
// raw <select>/<input> outside the field primitives. The rule is wired into
// eslint.config.js; these fixtures exercise it directly.

const linter = new Linter({ configType: 'flat' })

function lint(code) {
  return linter.verify(code, [{
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { poutine: poutinePlugin },
    rules: { 'poutine/no-raw-form-control': 'error' },
  }], 'fixture.tsx')
}

describe('poutine/no-raw-form-control', () => {
  it('flags a raw select and names SelectInput and UI-1', () => {
    const messages = lint('const a = <select value={v} onChange={f}><option>x</option></select>')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toMatch(/^UI-1/)
    expect(messages[0].message).toMatch(/SelectInput/)
  })

  it('flags a raw textarea and names TextareaInput and UI-1', () => {
    const messages = lint('const a = <textarea value={v} onChange={f} />')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toMatch(/^UI-1/)
    expect(messages[0].message).toMatch(/TextareaInput/)
  })

  it('names the primitive for each input type', () => {
    const cases = [
      ['checkbox', /CheckboxInput/],
      ['radio', /RadioGroup/],
      ['range', /RangeInput/],
      ['date', /DateInput/],
      ['file', /FileInput/],
      ['text', /TextInput/],
    ]
    for (const [type, primitive] of cases) {
      const messages = lint(`const a = <input type="${type}" />`)
      expect(messages, type).toHaveLength(1)
      expect(messages[0].message, type).toMatch(primitive)
    }
    expect(lint('const a = <input value={v} />')[0].message).toMatch(/TextInput/)
  })

  it('allows the settings-text-input pattern, the primitives and other elements', () => {
    const messages = lint(
      'const a = <>' +
      '<input className="settings-text-input" value={v} />' +
      '<input className={cx("settings-text-input", wide && "is-wide")} value={v} />' +
      '<SelectInput label="Kind" value={v} onChange={f} />' +
      '<CheckboxInput label="Urgent" checked={false} onChange={f} />' +
      '<TextareaInput label="Notes" value={v} onChange={f} />' +
      '<inputGroup />' +
      '</>',
    )
    expect(messages).toHaveLength(0)
  })

  it('respects a reasoned disable comment', () => {
    const messages = lint(
      'const a = <span>\n' +
      '  {/* eslint-disable-next-line poutine/no-raw-form-control -- decorative */}\n' +
      '  <input type="checkbox" readOnly />\n' +
      '</span>',
    )
    expect(messages).toHaveLength(0)
  })
})
