import { expect, it } from 'vitest'
import { linuxFileArguments, linuxFileIntake } from './fileIntake'

it('takes files from a second launch and skips flags and links', () => {
  expect(linuxFileArguments(['poutine', '--vault', '/vault', '/home/example/note.md', 'poutine://open'])).toEqual(['/home/example/note.md'])
  const delivered: string[][] = []
  linuxFileIntake.firstProcess(['poutine', '/home/example/note.md'], (paths) => { delivered.push(paths) })
  linuxFileIntake.secondLaunch(['poutine', '/home/example/note.md'], (paths) => { delivered.push(paths) })
  expect(delivered).toEqual([['/home/example/note.md']])
})
