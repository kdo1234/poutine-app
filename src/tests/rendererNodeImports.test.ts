import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The renderer bundle is built for the browser, where a `node:` module is an empty stub: a
 * renderer-reachable module that imports one breaks `npm run dev` and the build (the dev app
 * failed to load when the page helpers reached the Node-only source text extractor). This walks
 * the static, value imports from the renderer entry and fails on any `node:` import it reaches.
 * Type-only imports and dynamic `import()` are not bundled eagerly, so they are not followed.
 */
const root = resolve(__dirname, '../..')
const entry = join(root, 'src/main.tsx')
const extensions = ['.ts', '.tsx', '.mts', '/index.ts', '/index.tsx']

const importPattern = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gmu

function staticValueImports(source: string): string[] {
  const out: string[] = []
  for (const match of source.matchAll(importPattern)) {
    const specifier = match[1]
    if (specifier) out.push(specifier)
  }
  return out
}

function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier)
  if (/\.(ts|tsx|mts)$/u.test(base) && existsSync(base)) return base
  for (const extension of extensions) {
    const candidate = base.replace(/\.js$/u, '') + extension
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Every renderer-reachable module that imports a Node built-in, with the chain that reaches it. */
function nodeImportsReachableFrom(start: string): string[] {
  const seen = new Map<string, string | null>([[start, null]])
  const queue = [start]
  const found: string[] = []
  while (queue.length > 0) {
    const file = queue.shift() as string
    for (const specifier of staticValueImports(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('node:')) {
        const chain: string[] = []
        for (let at: string | null = file; at; at = seen.get(at) ?? null) chain.unshift(relative(root, at))
        found.push(`${specifier} via ${chain.join(' -> ')}`)
        continue
      }
      if (!specifier.startsWith('.')) continue
      const target = resolveLocal(file, specifier)
      if (!target || seen.has(target)) continue
      seen.set(target, file)
      queue.push(target)
    }
  }
  return found
}

describe('renderer node imports', () => {
  it('reaches no node: module from the renderer entry', () => {
    expect(nodeImportsReachableFrom(entry)).toEqual([])
  })
})
