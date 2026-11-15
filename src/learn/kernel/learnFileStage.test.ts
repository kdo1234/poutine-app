// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { stageLearnFilesTogether } from './learnFileStage'
import { at } from '../../test/at';

describe('stageLearnFilesTogether', () => {
  it('fetches every file before writing any, and writes successes in manifest order', async () => {
    const files = ['a.py', 'b.py', 'c.py']
    const started: string[] = []
    const pending: Array<{ resolve: (value: { bytes: Uint8Array } | { skip: string }) => void; reject: (error: unknown) => void }> = []
    const written: string[] = []
    const stage = stageLearnFilesTogether(files, (relPath) => new Promise((resolve, reject) => {
      started.push(relPath)
      pending.push({ resolve, reject })
    }), (relPath) => { written.push(relPath) })

    await vi.waitFor(() => expect(started).toEqual(files))
    expect(written).toEqual([])
    at(pending, 2).resolve({ bytes: new Uint8Array([3]) })
    await Promise.resolve()
    expect(written).toEqual([])
    at(pending, 0).resolve({ bytes: new Uint8Array([1]) })
    at(pending, 1).reject(new Error('EIO'))
    await expect(stage).resolves.toEqual([{ relPath: 'b.py', skip: 'Error: EIO' }])
    expect(written).toEqual(['a.py', 'c.py'])
  })

  it('skips a failed write and still writes the later files', async () => {
    const written: string[] = []
    const skipped = await stageLearnFilesTogether(
      ['a.py', 'b.py'],
      async (relPath) => ({ bytes: new Uint8Array([relPath.charCodeAt(0)]) }),
      (relPath) => {
        if (relPath === 'a.py') throw new Error('ENOSPC')
        written.push(relPath)
      },
    )
    expect(skipped).toEqual([{ relPath: 'a.py', skip: 'Error: ENOSPC' }])
    expect(written).toEqual(['b.py'])
  })
})
