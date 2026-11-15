// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import { createKindObject, type KindActions } from './kindHooks'

function fakeActions() {
  const creators = Object.fromEntries(objectKinds.map((kind) => [kind, vi.fn(() => kind)]))
  const actions = Object.fromEntries(objectKinds.map((kind) => [kind, { createObject: creators[kind] }])) as unknown as KindActions
  return { actions, creators }
}

describe('kindCreators', () => {
  it("createKindObject calls that kind's creator with the options", () => {
    const { actions, creators } = fakeActions()
    for (const kind of objectKinds) {
      expect(createKindObject(actions, kind, { mode: 'same-group', display: 'Typed' })).toBe(kind)
      expect(creators[kind]).toHaveBeenCalledWith({ mode: 'same-group', display: 'Typed' })
    }
  })

  it('a template reaches routine', () => {
    const { actions, creators } = fakeActions()
    createKindObject(actions, 'routine', { mode: 'same-group', template: 'daily-briefing' })
    expect(creators.routine).toHaveBeenCalledWith({ mode: 'same-group', template: 'daily-briefing' })
  })
})
