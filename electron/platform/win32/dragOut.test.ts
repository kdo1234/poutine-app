import { expect, it } from 'vitest'
import { windowsObjectDragOut } from './dragOut'

it('starts a drag only for a file with a real icon', () => {
  const dragged: string[] = []
  expect(windowsObjectDragOut({
    file: 'C:\\Users\\example\\note.md',
    icon: { isEmpty: () => false },
    startDrag: (drag) => { dragged.push(drag.file) },
  })).toBe(true)
  expect(dragged).toEqual(['C:\\Users\\example\\note.md'])
  expect(windowsObjectDragOut({ file: '', icon: { isEmpty: () => false }, startDrag: () => { throw new Error('dragged') } })).toBe(false)
})
