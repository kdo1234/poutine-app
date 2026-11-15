/**
 * window-session:* rows of the IPC channel table, and the tab-layout validator
 * app:resetViewState shares. ipcComposition.ts spreads the rows into the runtime table.
 */
import { isObjectKind } from '../domain/objectKindConfig'
import type { SaveWindowMountedVaultsRequest, SaveWindowTabLayoutRequest, SaveWindowTabLayoutResult } from './windowSessionTypes'
import { kindListSections, objectPanelShapes } from './objectPanelShapes.generated'
import { invoke, v } from './ipcContract'

/** Both tab layout saves send a whole PersistedTabLayout (src/app/types.ts, named here through the request). */
export const persistedTabLayout = v.shape<SaveWindowTabLayoutRequest['layout']>()({
  activeWorkspaceTabId: v.string,
  activeRightWorkspaceTabIds: v.arrayOf(v.string),
  rightWorkspaceTabGroups: v.arrayOf(v.arrayOf(v.string)),
  workspaceGroupShares: v.optional(v.arrayOf(v.number)),
  workspacePanels: v.arrayOf(v.union(...objectPanelShapes, v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'welcome' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('welcome'),
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'chat' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('chat'),
    chatId: v.string,
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'list' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('list'),
    section: v.literals<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'list' }>['section']>()({ chats: true, calendar: true, search: true, ...kindListSections }),
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'date' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('date'),
    date: v.string,
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'eval' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('eval'),
    evalTab: v.literals<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'eval' }>['evalTab']>()({ eval: true, 'test-gen': true, pairs: true, 'model-comparison': true }),
    filePath: v.optional(v.string),
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'raw' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('raw'),
    title: v.string,
    text: v.string,
    sourceId: v.string,
    filePath: v.optional(v.string),
    editable: v.optional(v.boolean),
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'object-history' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('object-history'),
    title: v.string,
    kind: v.union(v.oneOf('file'), v.is('an object kind', isObjectKind)),
    objectId: v.string,
    filePath: v.string,
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'report-compare' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('report-compare'),
    leftReportId: v.string,
    rightReportId: v.string,
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'utility' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('utility'),
    utility: v.literals<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'utility' }>['utility']>()({ tabs: true, jobs: true, schema: true, sql: true, docs: true, history: true, 'lan-sync': true, settings: true, 'model-info': true, files: true, integrity: true, flashcards: true, learn: true }),
  }), v.shape<Extract<SaveWindowTabLayoutRequest['layout']['workspacePanels'][number], { type: 'browser' }>>()({
    id: v.string,
    vaultId: v.string,
    type: v.oneOf('browser'),
    url: v.optional(v.string),
    title: v.optional(v.string),
  }))),
})

export const windowSessionIpcChannels = {
  // window
  'window-session:save-tab-layout': invoke<SaveWindowTabLayoutResult>()(v.shape<SaveWindowTabLayoutRequest>()({
    sessionId: v.string,
    vaultId: v.string,
    layout: persistedTabLayout,
    sidebar: v.optional(v.shape<NonNullable<SaveWindowTabLayoutRequest['sidebar']>>()({ width: v.number, collapsed: v.boolean })),
  })),
  'window-session:save-mounted-vaults': invoke<SaveWindowTabLayoutResult>()(v.shape<SaveWindowMountedVaultsRequest>()({
    sessionId: v.string,
    vaultIds: v.arrayOf(v.string),
    vaults: v.optional(v.arrayOf(v.shape<NonNullable<SaveWindowMountedVaultsRequest['vaults']>[number]>()({ id: v.string, name: v.string, path: v.string }))),
  })),
} as const
