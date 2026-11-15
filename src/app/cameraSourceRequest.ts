/**
 * "New Source from Camera" / "Scan Document": the Sources menu asks, the mounted camera host answers
 * (it owns the review sheet, so it is a component). Same registry shape as chatAttachCommand.
 */
type CameraSourceHandler = (mode: 'photo' | 'document') => void

const handlers: CameraSourceHandler[] = []

export function registerCameraSourceHandler(handler: CameraSourceHandler): () => void {
  handlers.push(handler)
  return () => {
    const index = handlers.indexOf(handler)
    if (index >= 0) handlers.splice(index, 1)
  }
}

/** False when no host is mounted (nothing happened). */
export function requestCameraSource(mode: 'photo' | 'document'): boolean {
  const handler = handlers.at(-1)
  handler?.(mode)
  return Boolean(handler)
}

/**
 * The "+" of Sources on a touch device: the mounted host opens one sheet (Import File…, Take Photo…,
 * Scan Document…). The caller passes what Import File… runs; the camera rows go through the same handler as
 * `requestCameraSource`, so the sheet and the Sources context menu run the same actions.
 */
type SourceAddHandler = (importFile: () => void) => void

const addHandlers: SourceAddHandler[] = []

export function registerSourceAddHandler(handler: SourceAddHandler): () => void {
  addHandlers.push(handler)
  return () => {
    const index = addHandlers.indexOf(handler)
    if (index >= 0) addHandlers.splice(index, 1)
  }
}

/** False when no host is mounted (the caller falls back to its direct action). */
export function requestSourceAddSheet(importFile: () => void): boolean {
  const handler = addHandlers.at(-1)
  handler?.(importFile)
  return Boolean(handler)
}
