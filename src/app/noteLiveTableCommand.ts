/**
 * Insert live table (A8). The only non-domain caller of the domain view template:
 * the palette command and the editor's insert-view button both come through here.
 */
import { objectKindDisplayName } from '../domain/objectKindConfig'
import {
  POUTINE_VIEW_BLOCK_LANGUAGE,
  POUTINE_VIEW_DEFAULT_LIMIT,
  poutineViewConfigs,
  poutineViewKinds,
  serializePoutineViewBlock,
  type PoutineViewKind,
} from '../domain/poutineViewBlock'
import { taskLiveTableMarkdown } from '../domain/taskNoteEmbeds'

export { poutineViewKinds }

export type LiveTableTarget = {
  insert: (markdown: string) => void
  openKindMenu?: () => void
}

const targets: LiveTableTarget[] = []

/** Fenced poutine-view block for `kind`. A kind-owned template wins; every other kind gets an empty table. */
export function liveTableMarkdown(kind: PoutineViewKind = 'task'): string {
  const owned = taskLiveTableMarkdown(kind)
  if (owned) return owned
  const columns = poutineViewConfigs[kind].columns.slice(0, 3)
  const yaml = serializePoutineViewBlock({
    kind,
    search: '',
    filters: {},
    sort: [],
    columns: [...columns],
    limit: POUTINE_VIEW_DEFAULT_LIMIT,
    view: 'table',
    rollups: [],
  })
  return `\`\`\`${POUTINE_VIEW_BLOCK_LANGUAGE}\n${yaml}\n\`\`\``
}

export function liveTableKindLabel(kind: PoutineViewKind): string {
  return objectKindDisplayName(kind)
}

/** The focused note editor claims the insert target (the last claim wins). */
export function registerLiveTableTarget(target: LiveTableTarget): () => void {
  targets.push(target)
  return () => {
    const index = targets.lastIndexOf(target)
    if (index >= 0) targets.splice(index, 1)
  }
}

/** Palette command: ask for the kind when the editor can, otherwise insert the task table. */
export function runInsertLiveTable(): boolean {
  const target = targets.at(-1)
  if (!target) return false
  if (target.openKindMenu) {
    target.openKindMenu()
    return true
  }
  target.insert(liveTableMarkdown('task'))
  return true
}

/** Kind chosen from the insert menu. */
export function commitLiveTableKind(kind: PoutineViewKind): boolean {
  const target = targets.at(-1)
  if (!target) return false
  target.insert(liveTableMarkdown(kind))
  return true
}
