import { join } from 'node:path'
import { expect, it } from 'vitest'
import { windowsFoundToolPaths, windowsToolPaths } from './components'

it('looks for Git under Program Files and never a Mac path', () => {
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  expect(windowsToolPaths().git).toContain(join(programFiles, 'Git', 'cmd', 'git.exe'))
  // The home folder is a POSIX path on a Mac or Linux host, so look for the Mac install folders.
  expect(Object.values(windowsToolPaths()).flat().filter((path) => /^\/(?:opt|usr|Applications|Library)\//u.test(path))).toEqual([])
  expect(windowsFoundToolPaths('not-a-tool', () => true)).toEqual([])
})
