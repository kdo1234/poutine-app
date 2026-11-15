// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../domain/objectKindConfig'
import { bindAppShellComposeRefs, type AppShellComposites } from './makeAppShellComposites'
import type { AppShellForwardRefs } from './useAppShellForwardRefs'
import { at } from '../test/at'

// The shell's per-kind editor states are forward refs whose default is
// { dirty: false, valid: false }. An unbound ref makes autosave skip that
// kind's panels and makes its draftSave refuse every save (the orchestrators
// validate through the same forwarded editor state).
describe('bindAppShellComposeRefs', () => {
  it('binds the editor state of every object kind', () => {
    const refs = new Proxy({} as Record<string, { current: unknown }>, {
      get: (target, key: string) => (target[key] ??= { current: undefined }),
    })
    const editorStates = Object.fromEntries(objectKinds.map((kind) => [kind, () => ({ dirty: true, valid: true })]))
    const comp = {
      personReferenceHelpers: {}, objectChatActions: {}, menus: {}, panelIconHelpers: {},
      objectStateHelpers: { editorStates },
    } as unknown as AppShellComposites

    bindAppShellComposeRefs(refs as unknown as AppShellForwardRefs, comp)

    const unbound = Object.keys(editorStates).filter((kind) => at(at(refs, 'editorStatesRef').current as Record<string, unknown>, kind) !== editorStates[kind])
    expect(unbound).toEqual([])
  })
})
