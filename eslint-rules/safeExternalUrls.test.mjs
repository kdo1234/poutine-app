import { describe, expect, it } from 'vitest'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { poutinePlugin } from './poutineLocalRules.mjs'
import { rawHrefMessage } from './safeExternalUrls.mjs'

// `poutine/no-raw-href` (SEC-2): fixtures exercise the rule directly; eslint.config.js wires it over src/.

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
    rules: { 'poutine/no-raw-href': 'error' },
  }], 'fixture.tsx')
}

describe('poutine/no-raw-href', () => {
  it('flags a raw computed href and window.open of a computed URL', () => {
    expect(lint('const a = <a href={note.url}>x</a>')).toHaveLength(1)
    expect(lint('function f(url) { return <a href={url}>x</a> }')).toHaveLength(1)
    expect(lint('let u = pick(); const a = <a href={u}>x</a>')).toHaveLength(1)
    expect(lint('window.open(action.href, "_blank")')).toHaveLength(1)
    expect(lint('const a = <a href={`${base}/x`}>x</a>')).toHaveLength(1)
    expect(lint('const a = <a href={`https://${host}/x`}>x</a>')).toHaveLength(1)
    expect(lint('const a = <a href={`/${path}`}>x</a>')).toHaveLength(1)
    expect(lint('const a = <a href={ok ? safeExternalUrl(u) : raw}>x</a>')).toHaveLength(1)
    expect(lint('const a = <a href={note.url}>x</a>')[0]?.message).toBe(rawHrefMessage)
  })

  it('accepts literals, safe templates, safeExternalUrl and consts built from them', () => {
    expect(lint('const a = <a href="https://example.com">x</a>')).toEqual([])
    expect(lint('const a = <a href={"#top"}>x</a>')).toEqual([])
    expect(lint('const a = <a href={`#${id}`}>x</a>')).toEqual([])
    expect(lint('window.open(`https://www.google.com/search?q=${q}`, "_blank")')).toEqual([])
    expect(lint('const a = <a href={safeExternalUrl(note.url)}>x</a>')).toEqual([])
    expect(lint('const a = <a href={safeExternalUrl(note.url) ?? undefined}>x</a>')).toEqual([])
    expect(lint('const href = safeExternalUrl(u); const a = <a href={href}>x</a>; window.open(href)')).toEqual([])
    expect(lint('const href = ok ? safeExternalUrl(u) : null; const a = <a href={href}>x</a>')).toEqual([])
  })
})
