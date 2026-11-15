import { createDomainContext } from './createDomainContext'
import type { WorkspaceApi } from './WorkspaceContextTypes'

export const [WorkspaceInnerProvider, useWorkspace] = createDomainContext<WorkspaceApi>('WorkspaceProvider')
