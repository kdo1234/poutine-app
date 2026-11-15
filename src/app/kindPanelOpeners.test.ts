import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { kindPanelOpeners } from './kindPanelOpeners'

describe('kindPanelOpeners', () => {
  it('every kind has its opener, calling open with that kind', () => {
    const open = vi.fn()
    const openers: Record<string, (id: string, mode?: 'new-group') => void> = { ...kindPanelOpeners(open) }
    expect(Object.keys(openers).length).toBe(objectKinds.length)
    for (const kind of objectKinds) {
      open.mockClear()
      openers[`open${kind.charAt(0).toUpperCase()}${kind.slice(1)}Panel`]?.('id_1', 'new-group')
      expect(open).toHaveBeenCalledWith(kind, 'id_1', 'new-group')
    }
  })
})
