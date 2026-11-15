import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ mobile: false }))
vi.mock('./deviceClass', () => ({ isMobileBuild: () => state.mobile }))

import { requestObjectFileDrag } from './objectFileDrag'

afterEach(() => {
  state.mobile = false
  delete window.poutine
})

describe('requestObjectFileDrag', () => {
  it('does not ask the Mac bridge on a mobile build or when the drag throws', () => {
    const dragObjectFile = vi.fn(() => { throw new Error('drag failed') })
    window.poutine = { dragObjectFile } as unknown as typeof window.poutine
    state.mobile = true
    requestObjectFileDrag({ root: '/vault', kind: 'note', id: 'note_a1' })
    expect(dragObjectFile).not.toHaveBeenCalled()
    state.mobile = false
    expect(() => requestObjectFileDrag({ root: '/vault', kind: 'note', id: 'note_a1' })).not.toThrow()
    expect(dragObjectFile).toHaveBeenCalledTimes(1)
  })
})
