import { vi } from 'vitest'
import { defaultObjectListFiltersByKind } from '../../../domain/objectListConfig'
import type { RowDockContext } from '../kindHooks'

/** A row context for a ui hook test: every call goes to a spy, rows are unscoped, the read model is absent. */
export function rowDockContextFixture(overrides: Partial<RowDockContext> = {}): RowDockContext {
  return {
    readModel: null,
    selectedObjectIds: {},
    objectListFiltersByKind: defaultObjectListFiltersByKind(),
    currentUserId: 'person_me',
    taskListToday: '2026-06-12',
    workspaceSearch: undefined,
    draftField: undefined,
    projectTreeCollapsed: undefined,
    toggleProjectTreeCollapsed: vi.fn(),
    openObjectKindPanel: vi.fn(),
    contextMenuState: (row) => ({ saved: true, pinned: row.pinned, archived: row.archived }),
    scoped: (_row, item) => item,
    rowDockItem: vi.fn(),
    taskDockItem: vi.fn(),
    taskPreviewMetaItems: vi.fn(),
    ...overrides,
  }
}
