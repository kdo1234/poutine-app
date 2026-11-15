import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutineLocalRulesPlugin, rawTextButtonMessage } from './textButtonPrimitive.mjs'

// `poutine/no-raw-text-button` (docs/ui-component-strategy.md → TextButton):
// raw `button-base button-text` buttons must be TextButton. The rule is wired
// into eslint.config.js; these fixtures exercise it directly so the test does
// not depend on which real files have been migrated.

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
    plugins: { poutine: poutineLocalRulesPlugin },
    rules: { 'poutine/no-raw-text-button': 'error' },
  }], 'fixture.tsx')
}

describe('poutine/no-raw-text-button', () => {
  it('flags a JSX className string', () => {
    const messages = lint('const a = <button type="button" className="button-base button-text extra">Go</button>')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toBe(rawTextButtonMessage)
    expect(messages[0].message).toMatch(/TextButton/)
  })

  it('flags a className built with cx()', () => {
    const messages = lint("const a = <button className={cx('button-base button-text', on && 'button-selected')}>Go</button>")
    expect(messages).toHaveLength(1)
  })

  it('flags a className template literal', () => {
    const messages = lint('const a = <button className={`button-base button-text tab${on ? \' button-selected\' : \'\'}`}>Go</button>')
    expect(messages).toHaveLength(1)
  })

  it('flags a .className assignment', () => {
    const messages = lint("const b = document.createElement('button'); b.className = 'button-base button-text'")
    expect(messages).toHaveLength(1)
  })

  it('does not flag other button roles or TextButton itself', () => {
    const messages = lint(
      'const a = <>' +
      '<button className="button-base button-icon-action">x</button>' +
      '<TextButton className="extra">Go</TextButton>' +
      '<span className="button-text">label</span>' +
      '</>',
    )
    expect(messages).toHaveLength(0)
  })

  it('does not flag the class string outside a className', () => {
    const messages = lint("const selector = '.button-base.button-text'; const doc = 'button-base button-text'")
    expect(messages).toHaveLength(0)
  })
})
