import { useEffect } from 'react'
import { platformMethod } from '../platform/platformApi'
import type { DeleteOperationEntry } from './objectDeleteOperation'
import { editUndoMenuStateFor } from './editUndoTarget'

/** Tells the Edit menu whether Undo is a text undo or the delete stack (SM12). */
export function useEditUndoMenuState(entries: readonly DeleteOperationEntry[]) {
  useEffect(() => {
    const publish = () => {
      platformMethod('setEditUndoMenu')?.(editUndoMenuStateFor(entries, document.activeElement))
    }
    publish()
    document.addEventListener('focusin', publish)
    document.addEventListener('focusout', publish)
    return () => {
      document.removeEventListener('focusin', publish)
      document.removeEventListener('focusout', publish)
    }
  }, [entries])
}
