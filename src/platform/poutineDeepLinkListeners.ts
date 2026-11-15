type PoutineDeepLinkListener = (url: string) => void

const listeners = new Set<PoutineDeepLinkListener>()

/** In-page listeners for a link the page just took. A listener that mounts later does not see it. */
export function subscribePoutineDeepLink(listener: PoutineDeepLinkListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitPoutineDeepLink(url: string) {
  for (const listener of listeners) listener(url)
}
