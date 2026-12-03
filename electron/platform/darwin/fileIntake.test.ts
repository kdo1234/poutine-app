import { expect, it } from 'vitest'
import { macFileIntake } from './fileIntake'

it('does not take launch arguments as a Mac file drop', () => {
  const delivered: string[][] = []
  macFileIntake.firstProcess(['Poutine', '/Users/example/note.md'], (paths) => { delivered.push(paths) })
  macFileIntake.secondLaunch(['Poutine', '/Users/example/note.md'], (paths) => { delivered.push(paths) })
  expect(delivered).toEqual([])
})
