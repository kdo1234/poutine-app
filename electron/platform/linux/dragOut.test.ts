import { expect, it } from 'vitest'
import { linuxObjectDragOut } from './dragOut'

it('starts a drag only for a file with a real icon', () => {
  const dragged: string[] = []
  expect(linuxObjectDragOut({
    file: '/home/example/note.md',
    icon: { isEmpty: () => false },
    startDrag: (drag) => { dragged.push(drag.file) },
  })).toBe(true)
  expect(dragged).toEqual(['/home/example/note.md'])
  expect(linuxObjectDragOut({ file: null, icon: { isEmpty: () => false }, startDrag: () => { throw new Error('dragged') } })).toBe(false)
})
