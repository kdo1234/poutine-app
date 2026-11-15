import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

/**
 * The one axe-core runner for the desktop layout lint (layoutLint.ts) and the mobile layout lint
 * (mobileLayoutLint.ts) (X7). It runs every WCAG 2.0/2.1/2.2 A and AA rule: no rule is disabled
 * (the `axe-disabled-rules` ratchet is 0); a known exception is a reasoned ignore of one finding.
 */
const axeWcagTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

export type AxeFinding = { id: string; impact?: string; help: string; target: string; html: string; failureSummary: string }

let axeSource: string | null = null
function loadAxeSource() {
  if (axeSource) return axeSource
  const require = createRequire(import.meta.url)
  axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
  return axeSource
}

/**
 * Violations in `include` (a selector; null: the topmost open modal, else the document), with
 * `exclude` subtrees left out. At most 25 nodes per rule.
 */
export async function runAxe(page: Page, options: { include: string | null; exclude?: string[] }): Promise<AxeFinding[]> {
  const hasAxe = await page.evaluate(() => typeof (window as unknown as { axe?: unknown }).axe === 'object')
  // Evaluated, not a script tag: the Electron renderer's CSP refuses inline scripts.
  if (!hasAxe) await page.evaluate(loadAxeSource())
  return page.evaluate(async ({ include, exclude, tags }) => {
    type AxeNode = { target: unknown[]; failureSummary?: string; html: string }
    type AxeViolation = { id: string; impact?: string; help: string; nodes: AxeNode[] }
    const axe = (window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<{ violations: AxeViolation[] }> } }).axe
    const modal = Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]')).pop()
    const root = (include ? document.querySelector(include) : null) ?? modal ?? document
    const context = exclude.length ? { include: [root], exclude } : root
    const result = await axe.run(context, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] })
    return result.violations.flatMap((violation) => violation.nodes.slice(0, 25).map((node) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      target: node.target.map(String).join(' '),
      html: node.html.slice(0, 160),
      failureSummary: node.failureSummary ?? '',
    })))
  }, { include: options.include, exclude: options.exclude ?? [], tags: axeWcagTags })
}
