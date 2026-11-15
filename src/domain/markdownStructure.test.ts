import { describe, expect, it } from 'vitest'
import lineCases from '../../shared/contracts/vault-text/line-cases.json' with { type: 'json' }
import { detectMarkdownStyle, markdownLineEnding, markdownTextLineStarts, markdownTextLines, withLineEnding } from './markdownStructure'

describe('detectMarkdownStyle', () => {
  it('reads the markers the document already uses', () => {
    expect(detectMarkdownStyle('* a\n\n_em_ __strong__\n\n~~~\ncode\n~~~\n\n***\n')).toEqual({
      bullet: '*', emphasis: '_', strong: '_', fence: '~', rule: '*',
    })
    expect(detectMarkdownStyle('- [ ] a\n\n*em* **strong**\n\n```\ncode\n```\n\n---\n')).toEqual({
      bullet: '-', emphasis: '*', strong: '*', fence: '`', rule: '-',
    })
  })

  it('reports nothing for constructs the document does not use', () => {
    expect(detectMarkdownStyle('Plain text')).toEqual({})
  })
})

describe('line endings', () => {
  it('detects CRLF documents and converts text to a given ending', () => {
    expect(markdownLineEnding('a\r\nb\r\n')).toBe('\r\n')
    expect(markdownLineEnding('a\nb\r\nc\n')).toBe('\n')
    expect(withLineEnding('a\nb\r\nc', '\r\n')).toBe('a\r\nb\r\nc')
    expect(withLineEnding('a\r\nb', '\n')).toBe('a\nb')
  })

  // TS half of shared/contracts/vault-text/line-cases.json (Swift: VaultIdentityContractTests.swift).
  it.each(lineCases.cases.map((entry) => [entry.name, entry.text, entry.lines] as const))('splits %s into lines like VaultText.lines', (_name, text, lines) => {
    expect(markdownTextLines(text)).toEqual(lines)
    expect(markdownTextLineStarts(text).map((span) => span.line)).toEqual(lines)
  })
})
