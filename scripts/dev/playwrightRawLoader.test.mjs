import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { load, resolve } from './playwrightRawLoader.mjs'

const repoRoot = new URL('../../', import.meta.url)
const parentURL = new URL('src/domain/taskListRules.ts', repoRoot).href

const rawFiles = [
  'shared/poutine-rules/rules/task-list.yaml',
  'shared/poutine-rules/rules/object-actions.yaml',
  'shared/poutine-rules/rules/capabilities/mac.yaml',
  'shared/poutine-rules/rules/capabilities/windows.yaml',
  'shared/poutine-rules/rules/capabilities/linux.yaml',
  'shared/poutine-rules/rules/capabilities/ipad.yaml',
  'shared/poutine-rules/rules/capabilities/iphone.yaml',
  'shared/poutine-rules/rules/navigation-registry.yaml',
]

describe('Electron Playwright ?raw loader', () => {
  it('returns each rules file as a string module, not JavaScript', async () => {
    for (const rel of rawFiles) {
      const resolved = await resolve(`../../${rel}?raw`, { parentURL }, () => {
        throw new Error('a ?raw import must not fall through')
      })
      expect(resolved.shortCircuit).toBe(true)
      expect(resolved.url.startsWith('file:')).toBe(false)
      const loaded = await load(resolved.url, { format: 'module' }, () => {
        throw new Error('a raw module must not fall through')
      })
      const source = String(loaded.source)
      expect(source.startsWith('export default ')).toBe(true)
      const literal = source.slice('export default '.length).trim().replace(/;$/, '')
      expect(JSON.parse(literal)).toEqual(readFileSync(new URL(rel, repoRoot), 'utf8'))
    }
  })

  it('leaves an ordinary import to the next resolver', async () => {
    let seen = ''
    const resolved = await resolve('./plain.ts', { parentURL }, (specifier) => {
      seen = specifier
      return { url: 'file:///plain.ts', shortCircuit: true }
    })
    expect(seen).toBe('./plain.ts')
    expect(resolved.url).toBe('file:///plain.ts')
  })
})
