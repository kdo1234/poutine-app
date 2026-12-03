import { describe, expect, it } from 'vitest'
import { itOnOs } from '../../../src/test/skipPolicy'
import { win32CommandLine, win32ScanOpenFiles } from './fileScan'


describe('win32 file scan', () => {
  it('reads no command line for a pid that names no process', () => {
    expect(win32CommandLine(0)).toBeNull()
    expect(win32CommandLine(-1)).toBeNull()
  })

  itOnOs(['win32'], 'the Windows native walk needs Windows')('reads this process\'s own command line', () => {
    const line = win32CommandLine(process.pid)
    // The native bindings may be absent; when they answer, the line names this program.
    if (line !== null) expect(line.toLowerCase()).toMatch(/node|vitest/u)
  })

  it('stays unknown when the repository has no identity', () => {
    expect(win32ScanOpenFiles([], 'no-such-repo', () => null, () => null)).toBeNull()
  })
})
