import { queryReadModelListRows, type ReadModelListQuerySource } from './readModelListRows'

/** Project preview counts from the project's read-model row (SQL over the whole vault, not loaded records). */
export function listProjectPreviewReadModelCounts(readModel: ReadModelListQuerySource | null | undefined, projectId: string) {
  const row = projectId
    ? queryReadModelListRows(readModel, { kind: 'project', filters: { id: projectId, archive: 'withArchived' }, limit: 1 }).rows[0]
    : undefined
  return {
    tasks: row?.taskCount ?? 0,
    subtasks: row?.openSubtaskCount ?? 0,
    subprojects: row?.subprojectCount ?? 0,
    transcripts: row?.transcriptCount ?? 0,
  }
}
