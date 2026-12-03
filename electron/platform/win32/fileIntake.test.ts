import { expect, it } from 'vitest'
import { windowsFileArguments } from './fileIntake'

it('takes files from the command line and skips flags and links', () => {
  expect(windowsFileArguments(['Poutine.exe', '--vault', 'C:\\vault', 'C:\\Users\\example\\note.md', 'poutine://open'])).toEqual(['C:\\Users\\example\\note.md'])
})
