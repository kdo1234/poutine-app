import { useCallback } from 'react'
import type { ObjectKind } from '../../domain/types'
import { useNavigation } from '../contexts/NavigationContextHooks'
import { useSession } from '../contexts/SessionContextHooks'
import { deleteObjectNow } from './objectActions'

/** Deletes one object of this vault through `object.delete-now` (no confirm dialog; the undo entry is recorded by the delete flow). A failure notifies once and reads as `cancelled`. */
export function useDeleteObjectNow() {
  const { navActions } = useNavigation()
  const { vaultId } = useSession()
  return useCallback((kind: ObjectKind, id: string) => deleteObjectNow(navActions, kind, id, vaultId), [navActions, vaultId])
}
