import { describe, expect, it } from 'vitest'
import { restoreBlockingPaths } from './objectHistoryRestore'

describe('restoreBlockingPaths (FR84)', () => {
  it('blocks only on the restored file, in either slash form', () => {
    expect(restoreBlockingPaths(['note/a.md', 'task/b.toml'], 'note/a.md')).toEqual(['note/a.md'])
    expect(restoreBlockingPaths(['note\\a.md'], 'note/a.md')).toEqual(['note\\a.md'])
    expect(restoreBlockingPaths(['task/b.toml', 'chat/c.json'], 'note/a.md')).toEqual([])
  })
})
