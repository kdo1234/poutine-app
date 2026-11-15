import { describe, expect, it } from 'vitest'
import type { WorkspacePanelTitleDeps } from './workspacePanelTitleDeps'
import { panelTitleFor } from './kindBehaviors'

describe('workspace panel title deps', () => {
  it('is the deps bag a registered panel title takes', () => {
    const title = panelTitleFor('note')
    const call = title as ((id: string, panel: object, deps: WorkspacePanelTitleDeps) => string) | undefined
    expect(call).toEqual(expect.any(Function))
  })
})
