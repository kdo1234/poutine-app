import type { AnyObjectSummary, NoteRecord, ObjectKind, PaperRecord, PersonRecord, ProjectRecord, SourceRecord, TaskRecord, TranscriptRecord } from '../domain/types'
import type { SidebarWorkspaceSectionMeta } from './sidebarRegistry'
import type { WorkspaceSection } from './types'

/** Deps for a kind's panel title. Its own module so a ui file does not import the registry. */
export interface WorkspacePanelTitleDeps {
  workspaceSectionMeta: Record<WorkspaceSection, SidebarWorkspaceSectionMeta>
  calendarAnchor?: Date
  tasks: TaskRecord[]
  notes: NoteRecord[]
  paperById: Map<string, PaperRecord>
  sourceById: Map<string, SourceRecord>
  transcriptRecords: TranscriptRecord[]
  personRecords: PersonRecord[]
  projectRecords: ProjectRecord[]
  draftField: (id: string, field: string, fallback: unknown) => unknown
  personReferenceLabel: (id: string) => string
  panelPersonName: (panel: { personId: string }) => string
  panelProjectName: (panel: { projectId: string }) => string
  objectSummary?: (kind: ObjectKind, id: string) => AnyObjectSummary | null
}
