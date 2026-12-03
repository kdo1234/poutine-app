import { describe, expect, it } from 'vitest'
import { commandLineFiles } from './commandLineFiles'

describe('commandLineFiles', () => {
  it('keeps file paths and drops the program, flags, their values and poutine links', () => {
    expect(commandLineFiles(['poutine', '--vault', '/vault', '--profile', '/p', '/home/example/note.md', '-x', 'poutine://open', 'b.md']))
      .toEqual(['/home/example/note.md', 'b.md'])
  })

  it('drops the dev entry point, empty arguments and the working directory', () => {
    expect(commandLineFiles(['electron', '.', '', process.cwd()])).toEqual([])
  })
})
