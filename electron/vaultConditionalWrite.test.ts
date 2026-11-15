import { rm, writeFile } from 'node:fs/promises'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contentRevision } from '../src/domain/contentRevision'
import { vaultWritePreconditionResult } from './vaultConditionalWrite'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('vaultWritePreconditionResult', () => {
  it('rejects a conditional write when the file on disk changed', async () => {
    const root = await temp.make('poutine-conditional-write-')
    roots.push(root)
    const path = join(root, 'note.md')
    await writeFile(path, 'external edit')
    await expect(vaultWritePreconditionResult(path, contentRevision('what the app read'))).resolves.toMatchObject({ ok: false, reason: 'changed' })
    await expect(vaultWritePreconditionResult(path, contentRevision('external edit'))).resolves.toEqual({ ok: true })
    await expect(vaultWritePreconditionResult(path, null)).resolves.toMatchObject({ ok: false, reason: 'exists' })
    await expect(vaultWritePreconditionResult(join(root, 'missing.md'), null)).resolves.toEqual({ ok: true })
    await expect(vaultWritePreconditionResult(path, undefined)).resolves.toEqual({ ok: true })
  })
})
