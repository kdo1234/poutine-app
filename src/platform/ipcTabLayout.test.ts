import { describe, expect, it } from 'vitest'
import { kindFacts, kindNames } from '../domain/kindData'
import { windowSessionIpcChannels } from './windowSessionIpcChannels'
import { validateIpcArgs } from './ipcContract'

const layoutWith = (workspacePanels: unknown[]) => ({
  sessionId: 's1',
  vaultId: 'v1',
  layout: { activeWorkspaceTabId: 't1', activeRightWorkspaceTabIds: [], rightWorkspaceTabGroups: [], workspacePanels },
})
const run = (panels: unknown[]) => validateIpcArgs(windowSessionIpcChannels, 'window-session:save-tab-layout', [layoutWith(panels)])
const check = (panels: unknown[]) => () => run(panels)

describe('the saved tab layout check (SEC-1)', () => {
  it('the layout check accepts an open tab of every kind', () => {
    for (const kind of kindNames) {
      const tab = { id: 'p', vaultId: 'v1', type: kind, [`${kind}Id`]: 'x' }
      const list = { id: 'p', vaultId: 'v1', type: 'list', section: kindFacts[kind].pluralId }
      expect(run([tab, list]), kind).toEqual([layoutWith([tab, list])])
    }
  })

  it('it refuses a tab with no id', () => {
    for (const kind of kindNames) expect(check([{ id: 'p', vaultId: 'v1', type: kind }]), kind).toThrow()
  })

  it('it refuses an unknown section', () => {
    expect(check([{ id: 'p', vaultId: 'v1', type: 'list', section: 'nothing' }])).toThrow()
  })
})
