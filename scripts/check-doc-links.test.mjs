import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const script = resolve(import.meta.dirname, 'check-doc-links.mjs')
const roots = []

const index = '- [a](a.md): owns a.\n- [other](other.md): owns other.\n'

function check(doc, { readme = index, extra = {} } = {}) {
  const root = temp.make('doc-links-')
  roots.push(root)
  mkdirSync(join(root, 'docs'))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'real.ts'), '')
  writeFileSync(join(root, 'docs', 'other.md'), '# other\n')
  writeFileSync(join(root, 'docs', 'a.md'), doc)
  writeFileSync(join(root, 'docs', 'README.md'), readme)
  for (const [path, text] of Object.entries(extra)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return spawnSync(process.execPath, [script, root], { encoding: 'utf8' })
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

describe('check-doc-links', () => {
  it('accepts links and backticked paths that exist', () => {
    const result = check('See [other](other.md#x), `src/real.ts`, `src/real.ts:12` and `src/real.ts:36-37,61`, https://x.test/[a](https://x.test).\n')
    expect(result.status).toBe(0)
  })

  it('reports a missing link and a missing backticked path with their line numbers', () => {
    const result = check('ok\n[gone](gone.md)\nand `src/missing.ts`\n')
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('docs/a.md:2: link gone.md')
    expect(result.stdout).toContain('docs/a.md:3: path src/missing.ts')
  })

  it('ignores fenced blocks for links and placeholders in paths', () => {
    expect(check('```\n[x](nope.md)\n```\n`src/<kind>.ts` `src/*.ts`\n').status).toBe(0)
  })

  it('checks nested docs and the root rules file, but not frozen history docs', () => {
    const readme = `${index}- [nested](sub/n.md): owns n.\n- [old](audits/old.md): frozen.\n`
    const result = check('ok\n', { readme, extra: { 'docs/sub/n.md': '`src/gone.ts`\n', 'AGENTS.md': '`src/lost.ts`\n', 'docs/audits/old.md': '`src/old.ts` Langfuse\n' } })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('docs/sub/n.md:1: path src/gone.ts')
    expect(result.stdout).toContain('AGENTS.md:1: path src/lost.ts')
    expect(result.stdout).not.toContain('old')
  })

  it('reports a doc with no line of its own in docs/README.md', () => {
    const missing = check('ok\n', { readme: '- [other](other.md): owns other.\n' })
    expect(missing.status).toBe(1)
    expect(missing.stdout).toContain('docs/a.md: no line in docs/README.md')
    const bare = check('ok\n', { readme: '- [a](a.md)\n- [other](other.md): owns other.\n' })
    expect(bare.stdout).toContain('docs/a.md: no line in docs/README.md')
  })

  it.each(['LiteLLM', 'Langfuse', 'Obsidian import', 'the model router', 'an applet', 'a string catalog', 'localization', 'a quiet retry', 'precheck', 'the merge chain'])('reports the removed feature %s', (term) => {
    const result = check(`ok\nWe use ${term} here.\n`)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('docs/a.md:2: removed feature')
  })

  it('allows a removed feature in a history section and on a line that records the removal', () => {
    expect(check('## History\n\nWe used Langfuse.\n\n### Older\n\nAnd LiteLLM.\n').status).toBe(0)
    expect(check('| T7 Langfuse | Removed |\n1. [removed] **Obsidian import**.\n').status).toBe(0)
    const after = check('## History\n\nWe used Langfuse.\n\n## Now\n\nWe use Langfuse.\n')
    expect(after.status).toBe(1)
    expect(after.stdout).toContain('docs/a.md:7: removed feature')
  })
})
