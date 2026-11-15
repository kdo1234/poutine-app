import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { htmlSinkAllowlist, htmlSinkMessage } from './untrustedContentSinks.mjs'

// `poutine/no-html-sink` (SEC-2): fixtures exercise the rule directly, independent
// of the real tree; eslint.config.js wires it over src/ and electron/.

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
    rules: { 'poutine/no-html-sink': 'error' },
  }], 'fixture.tsx')
}

describe('poutine/no-html-sink', () => {
  it('flags innerHTML and outerHTML reads and writes', () => {
    expect(lint("el.innerHTML = note.body")).toHaveLength(1)
    expect(lint("el['outerHTML'] = clip")).toHaveLength(1)
    expect(lint("const html = el.innerHTML")).toHaveLength(1)
  })

  it('flags insertAdjacentHTML, createContextualFragment and document.write', () => {
    expect(lint("el.insertAdjacentHTML('beforeend', html)")).toHaveLength(1)
    expect(lint("range.createContextualFragment(html)")).toHaveLength(1)
    expect(lint("document.write(html); document.writeln(html)")).toHaveLength(2)
  })

  it('flags dangerouslySetInnerHTML as a JSX attribute or a props key', () => {
    expect(lint('const a = <div dangerouslySetInnerHTML={{ __html: html }} />')).toHaveLength(1)
    expect(lint("createElement('div', { dangerouslySetInnerHTML: { __html: html } })")).toHaveLength(1)
  })

  it('cites the principle ID in its message', () => {
    const [message] = lint('el.innerHTML = html')
    expect(message.message).toBe(htmlSinkMessage)
    expect(message.message).toMatch(/^SEC-2 /)
  })

  it('ignores inert parsing, text content, other writes and code inside strings', () => {
    expect(lint([
      "const doc = new DOMParser().parseFromString(html, 'text/html')",
      'el.textContent = note.body',
      'stream.write(chunk)',
      "const probe = `document.documentElement.outerHTML`",
      "const sample = 'counts.innerHTML = \"\"'",
    ].join('\n'))).toHaveLength(0)
  })

  it('gives every allowlist entry a reason', () => {
    for (const reason of Object.values(htmlSinkAllowlist)) expect(reason.length).toBeGreaterThan(20)
  })
})
