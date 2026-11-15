import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const script = path.resolve(import.meta.dirname, 'scan-regex-a-trim-edges.mjs')

describe('scan-regex-a-trim-edges codemod', () => {
  it('reports on a dry run and rewrites with --write', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trim-edges-'))
    const file = path.join(dir, 'sample.ts')
    const source = "import { a } from './a'\n\nexport const x = (root: string) => root.replace(/\\/+$/u, '') + root.replace(/\\s+$/u, '')\n"
    try {
      fs.writeFileSync(file, source)
      expect(execFileSync('node', [script, file], { encoding: 'utf8' })).toContain('2 rewrite(s)')
      expect(fs.readFileSync(file, 'utf8')).toBe(source)
      execFileSync('node', [script, '--write', file])
      const written = fs.readFileSync(file, 'utf8')
      expect(written).toContain("trimTrailingAny(root, '/')")
      expect(written).toContain('root.trimEnd()')
      expect(written).toContain("import { trimTrailingAny } from ")
    } finally {
      fs.rmSync(dir, { recursive: true })
    }
  })
})
