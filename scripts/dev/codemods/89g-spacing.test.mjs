import { describe, expect, it } from 'vitest'
import { replaceSpacing, replaceSpacingLengths, spacingCodemodIncludes } from './89g-spacing.mjs'

describe('89g spacing codemod', () => {
  it('replaces exact margin, padding, gap, and inset lengths and nothing else', () => {
    const source = [
      '.row {',
      '  padding: 8px;',
      '  margin: 0 4px 6px 10px;',
      '  gap: 12px 2px;',
      '  inset: 8px 16px 1px;',
      '  padding-inline-start: 6px;',
      '  margin-top: -4px;',
      '  padding: 3px 5px 7px;',
      '  padding: 8px 1px;',
      '  width: 8px;',
      '  height: 4px;',
      '  font-size: 12px;',
      '  border-radius: 6px;',
      '  border-width: 2px;',
      '  border: 1px solid var(--line);',
      '  box-shadow: 0 6px 18px var(--shadow);',
      '  z-index: 8;',
      '  top: 8px;',
      '  left: 4px;',
      '  outline: 2px solid var(--accent);',
      '  --panel-content-inset: 10px;',
      '  --space-2: 8px;',
      '  --utility-heading-block-padding: 4px 0;',
      '  gap: var(--density-field-gap, 8px);',
      '  padding: var(--space-2, 8px) var(--space-3, 12px);',
      '  margin-top: var(--calendar-grid-start-gap, 2px);',
      '  padding: calc(var(--button-inline-size) + 8px);',
      '  scroll-margin-top: 8px;',
      '}',
      '/* padding: 8px */',
      '.keep { padding: 18px; }',
    ].join('\n')
    expect(replaceSpacing(source).source).toBe([
      '.row {',
      '  padding: var(--space-2);',
      '  margin: 0 var(--space-1) var(--space-1-5) var(--space-2-5);',
      '  gap: var(--space-3) var(--space-0-5);',
      '  inset: var(--space-2) var(--space-4) 1px;',
      '  padding-inline-start: var(--space-1-5);',
      '  margin-top: -4px;',
      '  padding: 3px 5px 7px;',
      '  padding: var(--space-2) 1px;',
      '  width: 8px;',
      '  height: 4px;',
      '  font-size: 12px;',
      '  border-radius: 6px;',
      '  border-width: 2px;',
      '  border: 1px solid var(--line);',
      '  box-shadow: 0 6px 18px var(--shadow);',
      '  z-index: 8;',
      '  top: 8px;',
      '  left: 4px;',
      '  outline: 2px solid var(--accent);',
      '  --panel-content-inset: 10px;',
      '  --space-2: 8px;',
      '  --utility-heading-block-padding: 4px 0;',
      '  gap: var(--density-field-gap, 8px);',
      '  padding: var(--space-2, 8px) var(--space-3, 12px);',
      '  margin-top: var(--calendar-grid-start-gap, 2px);',
      '  padding: calc(var(--button-inline-size) + var(--space-2));',
      '  scroll-margin-top: 8px;',
      '}',
      '/* padding: 8px */',
      '.keep { padding: 18px; }',
    ].join('\n'))
  })

  it('replaces string values in component style objects and leaves other strings', () => {
    const source = [
      "padding: '10px 0',",
      'paddingInlineStart: "6px",',
      "margin: '8px 0 4px',",
      "const note = 'padding: 8px'",
      'width: "12px",',
    ].join('\n')
    expect(replaceSpacing(source, { syntax: 'js' }).source).toBe([
      "padding: 'var(--space-2-5) 0',",
      'paddingInlineStart: "var(--space-1-5)",',
      "margin: 'var(--space-2) 0 var(--space-1)',",
      "const note = 'padding: 8px'",
      'width: "12px",',
    ].join('\n'))
  })

  it('does not treat a length inside a comment or an 18px as a scale step', () => {
    expect(replaceSpacingLengths('8px /* 4px */ 18px').value).toBe('var(--space-2) /* 4px */ 18px')
  })

  it('does not treat a JSX apostrophe as a string, so a later style value still changes', () => {
    const source = "Seed: the output's gradient.\nstyle={{ margin: '8px 0 4px' }}"
    expect(replaceSpacing(source, { syntax: 'js' }).source).toBe(
      "Seed: the output's gradient.\nstyle={{ margin: 'var(--space-2) 0 var(--space-1)' }}",
    )
  })

  it('skips the lock-screen stylesheet and test files', () => {
    expect(spacingCodemodIncludes('src/styles/app-lock.css')).toBe(false)
    expect(spacingCodemodIncludes('src/styles/theme.css')).toBe(true)
    expect(spacingCodemodIncludes('src/components/CodeTextEditor.tsx')).toBe(true)
    expect(spacingCodemodIncludes('src/styles/layoutRoles.test.ts')).toBe(false)
    expect(spacingCodemodIncludes('src/tests/principleRatchets.test.ts')).toBe(false)
  })
})
