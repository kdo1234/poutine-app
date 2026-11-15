import { normalizedSlashReferenceValue, splitPeopleDraft } from '../domain/references'
import { inboxKnownReference, knownReferencesFrom } from './objectReferenceResolution'
import type { ObjectKind, PersonRecord, ProjectRecord } from '../domain/types'
import { isObjectKind } from '../domain/objectKindConfig'
import { kindFromObjectReferenceId } from '../domain/objectReferenceLinks'
import { chooseReferenceOverView, chosenReferenceId } from './referenceChoosing'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import type { ReadModelReader, ReadModelView } from '../services/readModel/client/types'

export interface SlashReferenceResolverContext {
  /** The primary vault's reader: a slash command resolves its references through it when it runs
   *  (never a render answer that has not arrived); null: no read model, nothing resolves. */
  readModel: ReadModelReader | null
  projectRecords: ProjectRecord[]
  /** Loaded people (fresher than the index for their own ids) and the current user. */
  personRecords?: readonly PersonRecord[]
  currentUserId?: string
}

/**
 * A slash command is a choosing moment (KIND-3): each reference it names is resolved once,
 * when it runs, through the one resolver (src/app/referenceChoosing.ts) — an id, the
 * object whose title (or dated label) it exactly is, else the one object the bounded
 * search finds for it, or the person the person resolver names. Ambiguous or unmatched
 * text resolves to '', and the command leaves it in the draft as unresolved text for the
 * user to pick: never a silent first search match.
 */
export interface SlashReferenceResolver {
  resolveSlashReference: (kind: ObjectKind | 'chat', value: string) => Promise<string>
  resolveSlashReferenceList: (kind: ObjectKind, value: string) => Promise<string[]>
}

export function makeSlashReferenceResolver(ctx: SlashReferenceResolverContext): SlashReferenceResolver {
  // The Inbox project answers before the vault holds it; loaded projects answer first (unsaved names).
  const known = () => [inboxKnownReference, ...knownReferencesFrom(ctx.projectRecords, (project) => project.name)]

  /** Pure over a view: `resolveReadModelView` re-runs it until every lookup it asked is answered. */
  function slashReferenceIn(view: ReadModelView | null, kind: ObjectKind | 'chat', value: string) {
    const trimmed = normalizedSlashReferenceValue(kind, value)
    if (!trimmed) return ''
    // A chat is named by its id only.
    if (!isObjectKind(kind)) return kindFromObjectReferenceId(trimmed) === 'chat' ? trimmed : ''
    return chosenReferenceId(chooseReferenceOverView(view, kind, trimmed, {
      mode: 'unique',
      personRecords: ctx.personRecords,
      currentUserId: ctx.currentUserId,
      known: known(),
    }))
  }

  function resolved<T>(compute: (view: ReadModelView | null) => T): Promise<T> {
    return ctx.readModel ? resolveReadModelView(ctx.readModel, compute) : Promise.resolve(compute(null))
  }

  return {
    resolveSlashReference: (kind, value) => resolved((view) => slashReferenceIn(view, kind, value)),
    resolveSlashReferenceList: (kind, value) => resolved((view) => splitPeopleDraft(value)
      .map((item) => slashReferenceIn(view, kind, item))
      .filter(Boolean)),
  }
}
