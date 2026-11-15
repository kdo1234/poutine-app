import type { ProjectNameAvailability } from '../domain/projectNameAvailability'
import { sameFoldedName } from '../domain/nameFolding'
import type { ReadModelView } from '../services/readModel/client/types'

/** The read-model view project-name checks read through (render: `useReadModelView`; events: `resolveReadModelView`). */
export type ProjectNameReadModelSource = ReadModelView | null | undefined

/** Project-name duplicate checks over the whole vault: one folded-name read-model
 *  query (active projects, the project itself excluded). Ids are minted, so a name
 *  never collides with an id (L10N-1). 'unknown' while the read model has not
 *  answered (or cannot). */
export function projectNameAvailabilityFromReadModel(readModel: ProjectNameReadModelSource): ProjectNameAvailability {
  return (name, { selfId, selfName }) => {
    const trimmed = name.trim()
    if (!trimmed) return 'available'
    if (!readModel) return 'unknown'
    // A project whose record is not at hand, keeping its own name (its own id too).
    if (!selfId && selfName && sameFoldedName(selfName, trimmed)) return 'available'
    const sameName = readModel.read('objectIdsWithTitle', { kind: 'project', title: trimmed, options: { archive: 'active', excludeIds: selfId ? [selfId] : [], limit: 1 } })
    if (!sameName) return 'unknown'
    return sameName.length > 0 ? 'taken' : 'available'
  }
}
