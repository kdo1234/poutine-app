import type { KindRecords } from '../../domain/workspaceObjects'
import { normalizeObjectReferenceId } from '../../domain/objectReferences'
import { openObjectReference as openObjectReferenceAction, type ObjectReferenceOpenHandlers, type ObjectReferenceOpenRequest } from '../appActions'
import { boundHookIfDeclared, type KindActions } from '../kindHooks/kindHooks'
import type { NoteRecord, ObjectKind, TaskRecord } from '../../domain/types'
import type { WorkspaceOpenMode } from '../types'
import { objectReferenceResolverInput } from '../objectReferenceResolverInput'
import { mergedAwayPersonSurvivorId } from '../personReferenceReadModel'
import type { ObjectReferenceResolutionSource } from '../objectReferenceResolution'

export interface MakeOpenObjectReferenceDeps extends ObjectReferenceOpenHandlers {
  records: Pick<KindRecords, 'person' | 'project' | 'transcript' | 'paper' | 'source'>
  tasks: TaskRecord[]
  notes: NoteRecord[]
  chatRowsFor: (id: string) => Array<{ remoteId: string; title: string; path: string }> | undefined
  /** Multi-vault M2: the window's primary vault; object panels open scoped to it. */
  sessionVaultId?: string
  /** Multi-vault M2: opens an object of another mounted vault (brings that vault forward). */
  openInVault?: (vaultId: string, request: { kind: ObjectKind | 'chat'; id: string; mode?: WorkspaceOpenMode }) => void
  /** This vault's read model. A merged-away person id opens its survivor (FR74). */
  readModel?: ObjectReferenceResolutionSource
}

export function makeOpenObjectReference(deps: MakeOpenObjectReferenceDeps) {
  return function openObjectReference(reference: ObjectReferenceOpenRequest, mode?: WorkspaceOpenMode) {
    const rawId = normalizeObjectReferenceId(typeof reference === 'string' ? reference : reference.id)
    // An opener that names another vault (a merged row, search hit, palette result) is
    // honoured: that vault's object opens there, never as a same-id object of the primary.
    // Its person redirects are that vault's, so this vault's read model must not rewrite the id.
    if (typeof reference !== 'string' && reference.vaultId && deps.openInVault && reference.vaultId !== deps.sessionVaultId && reference.kind && reference.kind !== 'day') {
      const openMode = reference.mode ?? mode
      deps.openInVault(reference.vaultId, { kind: reference.kind, id: rawId, ...(openMode ? { mode: openMode } : {}) })
      return
    }
    const id = mergedAwayPersonSurvivorId(deps.readModel, rawId) ?? rawId
    const opened = typeof reference === 'string' ? id : { ...reference, id }
    openObjectReferenceAction(opened, objectReferenceResolverInput({
      ...deps,
      chats: deps.chatRowsFor(id),
    }), {
      openDay: deps.openDay,
      openChat: deps.openChat,
      openObjectKind: deps.openObjectKind,
    }, mode)
  }
}

export interface MakeOpenNamedObjectDraftDeps {
  workspaceReady: boolean
  kindActions: KindActions
}

export function makeOpenNamedObjectDraft(deps: MakeOpenNamedObjectDraftDeps) {
  /** Opens a new draft panel of a kind declaring `openNamedDraft`; returns its provisional id (its draft key,
   *  APP-2), or '' when the workspace is not ready (checked before the hook, or a draft opens too early). */
  return function openNamedObjectDraft(kind: 'person' | 'project', mode?: WorkspaceOpenMode): string {
    if (!deps.workspaceReady) return ''
    return boundHookIfDeclared(deps.kindActions, kind, 'openNamedDraft')?.(mode) ?? ''
  }
}
