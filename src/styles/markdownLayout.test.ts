// @vitest-environment node
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from './testCssImports'

const markdownCss = readCssWithImports(resolve(__dirname, './markdown.css'))

describe('markdown layout css', () => {
  it('keeps markdown blocks inside narrow mobile panels', () => {
    expect(markdownCss).toMatch(/\.markdown-text ul,\s*\.markdown-text ol\s*{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-text blockquote\s*{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-text pre\s*{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;/s)
  })

  it('prints only the marked rendered note', () => {
    expect(markdownCss).toContain('@media print')
    expect(markdownCss).toContain('html[data-note-printing] *')
    expect(markdownCss).toContain('display: none !important')
    expect(markdownCss).toContain('[data-note-printing="note"]')
  })

  it('prevents rich markdown content from forcing horizontal page overflow', () => {
    expect(markdownCss).toMatch(/\.markdown-text table\s*{[^}]*display:\s*block;[^}]*width:\s*max-content;[^}]*max-width:\s*100%;[^}]*overflow-x:\s*auto;/s)
    expect(markdownCss).toMatch(/\.markdown-text a\s*{[^}]*overflow-wrap:\s*anywhere;/s)
    expect(markdownCss).toMatch(/\.markdown-text code\s*{[^}]*overflow-wrap:\s*anywhere;/s)
    expect(markdownCss).toMatch(/\.markdown-text pre code\s*{[^}]*overflow-wrap:\s*normal;/s)
    expect(markdownCss).toMatch(/\.markdown-text img,\s*\.markdown-text video\s*{[^}]*max-width:\s*100%;[^}]*height:\s*auto;/s)
  })
})
