import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { itOnOs } from '../../src/test/skipPolicy'
import { useTempDirs } from '../../src/test/tempDirs'
import { cloneFilesWithCp } from './cloneFiles'
import * as host from './host'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// A successful clone needs an APFS volume; src/learn/listening/audioCache.test.ts clones for real there.
describe('cloneFilesWithCp', () => {
  itOnOs(['darwin'], 'cp -c is the macOS clone')('names the failure when a source cannot be cloned', () => {
    const dest = join(temp.make('clone-files-'), 'out')
    mkdirSync(dest)
    expect(cloneFilesWithCp([join(dest, 'missing.txt')], dest)).toContain('missing.txt')
  })

  it('answers a named reason without starting cp off macOS', () => {
    const platform = vi.spyOn(host, 'hostPlatform').mockReturnValue('win32')
    expect(cloneFilesWithCp(['a'], 'b')).toBe('cp -c clones files on macOS only')
    platform.mockRestore()
  })
})
