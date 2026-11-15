import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { rawMenuItemMessage, rawMenuMessage } from './menuItemPrimitive.mjs'

// `poutine/no-raw-menuitem` (docs/ui-component-strategy.md "Atom Controls" → MenuItem, UI-1):
// raw `role="menuitem"` elements and `button-menu-row` classes outside MenuItem. The rule
// is wired into eslint.config.js; these fixtures exercise it directly so the test does not
// depend on which real files have been migrated.

const linter = new Linter({ configType: 'flat' })

function lint(code, rule = 'poutine/no-raw-menuitem') {
  return linter.verify(code, [{
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { poutine: poutinePlugin },
    rules: { [rule]: 'error' },
  }], 'fixture.tsx')
}

describe('poutine/no-raw-menuitem', () => {
  it('flags a raw role="menuitem" button and names MenuItem and UI-1', () => {
    const messages = lint('const a = <button type="button" role="menuitem" onClick={f}>Open</button>')
    expect(messages).toHaveLength(1)
    expect(messages[0].message).toBe(rawMenuItemMessage)
    expect(messages[0].message).toMatch(/^UI-1/)
    expect(messages[0].message).toMatch(/MenuItem/)
  })

  it('flags menuitemcheckbox, menuitemradio and expression-literal roles', () => {
    expect(lint('const a = <div role="menuitemcheckbox" aria-checked>x</div>')).toHaveLength(1)
    expect(lint('const a = <div role="menuitemradio" aria-checked>x</div>')).toHaveLength(1)
    expect(lint("const a = <span role={'menuitem'}>x</span>")).toHaveLength(1)
    expect(lint('const a = <span role={`menuitem`}>x</span>')).toHaveLength(1)
  })

  it('flags the button-menu-row class in a className string, cx() call or template literal', () => {
    expect(lint('const a = <button className="button-menu-row extra">x</button>')).toHaveLength(1)
    expect(lint("const a = <button className={cx('button-base button-menu-row', on && 'is-selected')}>x</button>")).toHaveLength(1)
    expect(lint('const a = <button className={`button-menu-row row${on ? \' is-active\' : \'\'}`}>x</button>')).toHaveLength(1)
  })

  it('reports a raw menu row with both the role and the class once per attribute', () => {
    const messages = lint('const a = <button type="button" className="button-menu-row" role="menuitem">x</button>')
    expect(messages).toHaveLength(2)
  })

  it('does not flag MenuItem, other roles, dynamic roles or look-alike classes', () => {
    const messages = lint(
      'const a = <>' +
      '<MenuItem onClick={f}>Open</MenuItem>' +
      '<MenuItem role="option" bare>Row</MenuItem>' +
      '<MenuItem role="menuitemcheckbox" aria-checked>Row</MenuItem>' +
      '<div role="menu"><span role="option">x</span></div>' +
      '<button role={role}>x</button>' +
      '<button className="button-menu-row-danger">x</button>' +
      '<span className="phone-overflow-item-label">x</span>' +
      '</>',
    )
    expect(messages).toHaveLength(0)
  })

  it('does not flag the class string outside a className', () => {
    const messages = lint("const selector = '.button-menu-row'; const role = 'menuitem'")
    expect(messages).toHaveLength(0)
  })
})

describe('poutine/no-raw-menu (item 77 M1)', () => {
  const menuLint = (code) => lint(code, 'poutine/no-raw-menu')

  it('flags a raw role="menu" element or popover and names ActionMenu and UI-1', () => {
    for (const code of [
      'const a = <div role="menu">x</div>',
      "const a = <AnchoredPopover role={'menu'} onDismiss={f}>x</AnchoredPopover>",
    ]) {
      const messages = menuLint(code)
      expect(messages).toHaveLength(1)
      expect(messages[0].message).toBe(rawMenuMessage)
      expect(messages[0].message).toMatch(/^UI-1.*ActionMenu/)
    }
  })

  it('passes the owner, other roles and a role passed through', () => {
    expect(menuLint('const a = <ActionMenu aria-label="Vaults" onDismiss={f}>x</ActionMenu>')).toHaveLength(0)
    expect(menuLint('const a = <div role="menubar">x</div>')).toHaveLength(0)
    expect(menuLint('const a = <div role="dialog">x</div>')).toHaveLength(0)
    expect(menuLint('const a = <div role={role}>x</div>')).toHaveLength(0)
  })
})
