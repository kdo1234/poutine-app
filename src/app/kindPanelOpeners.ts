import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { WorkspaceOpenMode } from './types'

export type OpenObjectKindPanel = (kind: ObjectKind, id: string, mode?: WorkspaceOpenMode) => void
/** The one-kind names narrow contexts keep (`ctx.openTaskPanel`). Shared code calls `openObjectKindPanel`. */
export type KindPanelOpeners = { readonly [K in ObjectKind as `open${Capitalize<K>}Panel`]: (id: string, mode?: WorkspaceOpenMode) => void }

export function kindPanelOpeners(open: OpenObjectKindPanel): KindPanelOpeners
export function kindPanelOpeners(open: OpenObjectKindPanel): unknown {
  return Object.fromEntries(objectKinds.map((kind) => [
    `open${kind.charAt(0).toUpperCase()}${kind.slice(1)}Panel`,
    (id: string, mode?: WorkspaceOpenMode) => open(kind, id, mode),
  ]))
}
