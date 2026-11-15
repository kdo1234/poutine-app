import type { ObjectKind } from '../../domain/types'
import type { WorkspacePanel } from '../types'
import type { ObjectMutationReport, SaveManyRequest } from '../objectMutationCoordinator'
import type { ShowAppError } from '../../services/vaultFileErrorMessage'

export interface RenameObjectWorkspaceContext {
  workspaceReady: boolean
  vaultPath: string
  setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => void
  clearObjectEditorState: (oldKey: string, newKey: string) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  setActiveWorkspaceTabId: (updater: (current: string) => string) => void
  setActiveRightWorkspaceTabIds: (updater: (current: string[]) => string[]) => void
  setFocusedWorkspacePanelId: (updater: (current: string) => string) => void
  setRightWorkspaceTabGroups: (updater: (current: string[][]) => string[][]) => void
  setWorkspacePanels: (updater: (current: WorkspacePanel[]) => WorkspacePanel[]) => void
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  showAppError: ShowAppError
}
