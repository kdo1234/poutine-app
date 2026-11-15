import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const phrase = 'Revert this run'

function componentTsx(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return componentTsx(path)
    return path.endsWith('.tsx') && !path.includes('.test.') ? [path] : []
  })
}

describe('one revert-run component (UI-2)', () => {
  it('keeps the revert button text in AgentRunRevertAction only', () => {
    expect(readdirSync('src/components').length).toBeGreaterThan(0)
    const hits = componentTsx('src/components').filter((file) => readFileSync(file, 'utf8').includes(phrase))
    expect(hits).toEqual(['src/components/AgentRunRevertAction.tsx'])
  })
})
