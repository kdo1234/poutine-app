import { describe, expect, it } from 'vitest'
import { isTestFile, rewriteSupportHelper, rewriteTempDirs } from './s19-use-temp-dirs.mjs'

const file = 'electron/foo.test.ts'

function rewritten(text, path = file) {
  const result = rewriteTempDirs(text, path)
  expect(result.skipped, result.skipped).toBeUndefined()
  return result.text
}

describe('s19 useTempDirs codemod', () => {
  it('turns a tmpdir mkdtemp into useTempDirs and keeps the file rm', () => {
    const next = rewritten(`import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import {
  thing,
} from './mod'

const dir = mkdtempSync(join(tmpdir(), 'poutine-x-'))
afterAll(() => rmSync(dir, { recursive: true }))
`)
    expect(next).toContain("} from './mod'\nimport { useTempDirs } from '../src/test/tempDirs'\n")
    expect(next).toContain('eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook\nconst temp = useTempDirs(\'poutine-\', { until: \'all\' })')
    expect(next).not.toContain("import { join }")
    expect(next).toContain("const dir = temp.make('poutine-x-')")
    expect(next).toContain('afterAll(() => rmSync(dir, { recursive: true }))')
    expect(next).not.toMatch(/import \{\s*import/u)
    expect(next).not.toContain('mkdtempSync')
    expect(next).not.toContain('tmpdir')
    expect(next).toContain('readFileSync')
    expect(rewriteTempDirs(next, file).changed).toBe(false)
  })

  it('keeps a tmpdir import that is still used, and a prefix expression', () => {
    const next = rewritten(`import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const prefix = 'poutine-'
const dir = mkdtempSync(join(tmpdir(), prefix + 'x-'))
const other = tmpdir()
`)
    expect(next).toContain('temp.make(prefix + \'x-\')')
    expect(next).toContain("import { tmpdir } from 'node:os'")
    expect(next).toContain('const other = tmpdir()')
  })

  it('does not rewrite a file when any mkdtemp is not join(tmpdir(), prefix)', () => {
    const text = `import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = mkdtempSync(join(tmpdir(), 'poutine-'))
const nested = mkdtempSync(join(root, 'profile-'))
`
    expect(rewriteTempDirs(text, file)).toEqual({ skipped: 'a mkdtemp call is not join(tmpdir(), prefix)' })
  })

  it('leaves string fixtures, playwright, and non-calls alone', () => {
    const fixture = `const sample = "mkdtempSync(join(tmpdir(), 'fixture-'))"\n`
    expect(rewriteTempDirs(fixture, 'src/tests/principleRatchets.test.ts')).toMatchObject({ changed: false })
    const playwright = `import { test } from '@playwright/test'\nmkdtempSync(join(tmpdir(), 'a-'))\n`
    expect(rewriteTempDirs(playwright, 'a.test.ts').skipped).toBe('playwright')
  })

  it('names a second pool keptTemp when temp is already useTempDirs', () => {
    const next = rewritten(`import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useTempDirs } from '../src/test/tempDirs'
const temp = useTempDirs('poutine-file-tail-')
const dir = mkdtempSync(join(tmpdir(), 'other-'))
`)
    expect(next).toContain("const keptTemp = useTempDirs('poutine-', { until: 'all' })")
    expect(next).toContain("keptTemp.make('other-')")
    expect(next).toContain("const temp = useTempDirs('poutine-file-tail-')")
    expect(next.match(/import \{ useTempDirs \}/gu)).toHaveLength(1)
  })

  it('points tempDirsRemovedAfterEach at useTempDirs until each', () => {
    const next = rewriteSupportHelper(`import { tempDirsRemovedAfterEach } from '../tests/support/tempDirs'
const tempDirs = tempDirsRemovedAfterEach()
const dir = tempDirs.make('poutine-clip-')
`, 'electron/foo.test.ts')
    expect(next.changed).toBe(true)
    expect(next.text).toContain("import { useTempDirs } from '../src/test/tempDirs'")
    expect(next.text).toContain('eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook\nconst tempDirs = useTempDirs(\'poutine-\')')
    expect(next.text).toContain("tempDirs.make('poutine-clip-')")
    expect(next.text).not.toContain('tempDirsRemovedAfterEach')
    const mjs = rewriteSupportHelper(`import { tempDirsRemovedAfterEach } from '../tests/support/tempDirs.ts'\nconst tempDirs = tempDirsRemovedAfterEach()\n`, 'scripts/ci.test.mjs')
    expect(mjs.text).toContain("import { useTempDirs } from '../src/test/tempDirs.ts'")
    expect(mjs.text).not.toContain('react-hooks/rules-of-hooks')
  })

  it('treats only test and spec files as in scope', () => {
    expect(isTestFile('electron/main.ts')).toBe(false)
    expect(isTestFile('electron/foo.test.ts')).toBe(true)
    expect(isTestFile('tests/foo.e2e.ts')).toBe(false)
    expect(isTestFile('scripts/dev/codemods/s19-use-temp-dirs.test.mjs')).toBe(true)
  })
})
