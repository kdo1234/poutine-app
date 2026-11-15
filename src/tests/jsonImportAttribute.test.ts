import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { normalizeRepoPath, sourceFiles } from './sourceFileScanner'

// Node's ESM loader refuses a JSON import without `with { type: 'json' }`; the e2e specs load src/domain
// straight through Node, so a bare import there fails before any spec runs (the stage gate).
const bareJsonImport = /(?:\bfrom\s+|\bimport\()\s*['"][^'"]*\.json['"]\s*\)?\s*$/m

describe('JSON imports', () => {
  it('every static or dynamic JSON import under src/ and electron/ carries the json type attribute', async () => {
    const files = (await Promise.all(['src', 'electron'].map((root) => sourceFiles(root, { sourceExtensions: new Set(['.ts', '.tsx']) })))).flat()
    const bare = files.filter((file) => bareJsonImport.test(readFileSync(file, 'utf8'))).map(normalizeRepoPath)
    expect(bare).toEqual([])
  })
})
