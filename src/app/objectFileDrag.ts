import { isMobileBuild } from './deviceClass'
import { objectRelativePath } from '../domain/objectStorage'

export type ObjectFileDragRequest = {
  root: string
  kind: string
  id: string
}

/**
 * Mac drag-out (SM15). Asks main to set this drag's file via `webContents.startDrag`.
 * Does not cancel the drag: no bridge, no object file, or a refused path leaves the
 * in-app drop data already on the event.
 */
export function requestObjectFileDrag(request: ObjectFileDragRequest) {
  if (isMobileBuild()) return
  if (!request.root || objectRelativePath(request.kind, request.id) === '') return
  const send = window.poutine?.dragObjectFile
  if (!send) return
  try {
    send(request)
  } catch {
    // best-effort: a failed native drag must not break the in-app drop
  }
}
