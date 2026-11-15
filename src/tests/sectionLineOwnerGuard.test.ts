// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readScannedFiles } from './sourceFileScanner'
import { at } from '../test/at';

// UI-6: a line goes between two adjacent visible groups, and the stack that lays them out
// (SectionStack, src/components/SectionStack.tsx) is the one thing that draws it. A section never
// draws a line above or below itself: it can't know whether something is showing next to it, and
// such a line doubled under the panel's own line when Subtasks became a task's first section.

const lineOwnerCss = 'src/styles/forms-fields.css'
/** The per-section line switches the stack replaced; none may come back. */
const retiredSwitches = /\b(?:dividerBefore|related-list-divider-before|related-list-no-header-divider|object-action-divider)\b/u
/** A related section, or a stack group, styled with a horizontal line of its own. */
const sectionSelector = /(?:\.related-list|\.section-group)(?![\w-])/u
const horizontalLine = /\bborder-(?:top|bottom|block-start|block-end|block)(?:-(?:width|style|color))?\s*:\s*(?!0\b|none\b|transparent\b)[^;]+;/u

function isTestFile(path: string) {
  return /\.test\.tsx?$/u.test(path) || path.startsWith('src/tests/')
}

/** `[selector, body]` of each plain CSS rule (at-rule wrappers are skipped, their inner rules kept). */
function cssRules(css: string): Array<[string, string]> {
  return [...css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}@;]+)\{([^{}]*)\}/gu)].map((match) => [at(match, 1).trim(), at(match, 2)])
}

/** The rules that give a related section or a stack group a line of its own. */
function sectionOwnLines(css: string): string[] {
  return cssRules(css).filter(([selector, body]) => sectionSelector.test(selector) && horizontalLine.test(body)).map(([selector]) => selector)
}

describe('UI-6: the section stack owns the lines between groups', () => {
  it('finds a section that draws its own line', () => {
    expect(sectionOwnLines('.related-list.compact { padding: 0; border-top: 1px solid red; }')).toEqual(['.related-list.compact'])
    expect(sectionOwnLines('@media (width < 600px) { .section-group { border-block-start: 1px solid; } }')).toEqual(['.section-group'])
    expect(sectionOwnLines('.related-list-header { border-bottom: 0; } .related-list h2 { color: red; }')).toEqual([])
  })

  it('draws the line once, in the stack, between adjacent groups only', async () => {
    const owner = at(await readScannedFiles(['src/styles'], { sourceExtensions: new Set(['.css']) }).then((files) => files.filter((file) => file.relativePath === lineOwnerCss)), 0)
    expect(cssRules(owner.text).filter(([selector, body]) => selector === '.section-stack > * + *' && horizontalLine.test(body))).toHaveLength(1)
  })

  it('no section draws its own line, and the per-section switches stay gone', async () => {
    const files = (await readScannedFiles(['src'], { sourceExtensions: new Set(['.ts', '.tsx', '.css']) })).filter((file) => !isTestFile(file.relativePath))
    const ownLines = files.filter((file) => file.relativePath.endsWith('.css')).flatMap((file) => sectionOwnLines(file.text).map((selector) => `${file.relativePath}: ${selector}`))
    const switches = files.filter((file) => retiredSwitches.test(file.text)).map((file) => file.relativePath)
    expect(ownLines).toEqual([])
    expect(switches).toEqual([])
  })
})
