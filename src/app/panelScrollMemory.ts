import { boundedCache } from '../domain/boundedCache'
import { scrollMemoryLimit } from './tabNavigationHistory'

/** The offset each panel's one scroll body (`.screen-scroll`) was last left at, keyed by panel id. */
const offsets = boundedCache<string, number>(scrollMemoryLimit)
const scrollBodySelector = '.screen-scroll'
const restoreAttempts = 8

export function rememberedPanelScroll(panelId: string): number {
  return offsets.get(panelId) ?? 0
}

function rememberPanelScroll(panelId: string, top: number) {
  if (top > 0) offsets.set(panelId, top)
  else offsets.invalidate(panelId)
}

export function forgetPanelScroll(panelId: string) {
  offsets.invalidate(panelId)
}

/**
 * Remembers a panel body's scroll offset while it shows and puts it back when the panel mounts again
 * (a tab switch remounts the panel). The body fills in after mount, so the restore retries on the
 * next frames until the content is tall enough. Returns the cleanup.
 */
export function attachPanelScrollMemory(root: HTMLElement, panelId: string): () => void {
  let restoring = true
  const onScroll = (event: Event) => {
    const target = event.target
    if (restoring || !(target instanceof HTMLElement) || !target.matches(scrollBodySelector)) return
    rememberPanelScroll(panelId, target.scrollTop)
  }
  root.addEventListener('scroll', onScroll, true)
  const wanted = rememberedPanelScroll(panelId)
  let frame = 0
  let attempts = 0
  const restore = () => {
    const body = root.querySelector<HTMLElement>(scrollBodySelector)
    if (body && wanted > 0 && body.scrollTop !== wanted) body.scrollTop = wanted
    attempts += 1
    if (wanted > 0 && attempts < restoreAttempts && (!body || body.scrollTop !== wanted)) frame = requestAnimationFrame(restore)
    else restoring = false
  }
  if (wanted > 0) restore()
  else restoring = false
  return () => {
    root.removeEventListener('scroll', onScroll, true)
    cancelAnimationFrame(frame)
  }
}

const refCallbacks = boundedCache<string, (node: HTMLElement | null) => void>(scrollMemoryLimit)
const cleanups = new WeakMap<HTMLElement, () => void>()

/** A stable ref callback for the panel's wrapper element (usable inside a render loop, no hook needed). */
export function panelScrollMemoryRef(panelId: string): (node: HTMLElement | null) => void {
  const cached = refCallbacks.get(panelId)
  if (cached) return cached
  let attached: HTMLElement | null = null
  const callback = (node: HTMLElement | null) => {
    if (attached) cleanups.get(attached)?.()
    attached = node
    if (node) cleanups.set(node, attachPanelScrollMemory(node, panelId))
  }
  refCallbacks.set(panelId, callback)
  return callback
}
