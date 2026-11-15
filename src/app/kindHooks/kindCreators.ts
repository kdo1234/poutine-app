import type { ObjectKind } from '../../domain/types'
import type { WorkspaceOpenMode } from '../types'

/** What every kind's "New" takes. `display` is the typed title: the save writes it to the kind's display field. */
export type CreateBase = { mode?: WorkspaceOpenMode; display?: string }
/** A kind's other starting values. A kind with none takes only `CreateBase`. */
type KindCreateExtras = {
  task: { projectId?: string; parentTaskId?: string; assignees?: string[]; transcriptId?: string; dueDate?: string }
  note: { taskId?: string; personId?: string; people?: string[]; projectId?: string; transcriptId?: string }
  transcript: { date?: string; projectId?: string; taskId?: string; participants?: string[] }
  project: { parentProjectId?: string }
  routine: { template?: 'blank' | 'daily-briefing' }
}
export type CreateOptions<K extends ObjectKind> = CreateBase & (K extends keyof KindCreateExtras ? KindCreateExtras[K] : unknown)
/** Project and task answer the new id at once, paper and transcript in a promise, the rest nothing. */
export type CreateResult = string | void | Promise<string | void>
/** `crud.create`: a creator for a kind only known at the call, options tied to it. */
export type CreateAnyKind = <K extends ObjectKind>(kind: K, options?: CreateOptions<K>) => CreateResult
