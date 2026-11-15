/**
 * Where you left each page (PLAN.md §16.3 item 10): its last tab and scroll position. A per-device
 * convenience kept in browser storage, never synced; every read and write tolerates storage being
 * missing or blocked (private windows, previews). Your place in a course, the next thing to learn,
 * is not here: it comes from the study records (`firstIncompleteConceptId`, Continue in LearnPanel).
 */

import { deviceStorage, deviceStorageKeys } from '../../services/deviceStore'

type ConceptPlaceTab = 'read' | 'see' | 'run'

export interface ConceptPlace {
  tab: ConceptPlaceTab
  scrollTop: number
}

/** Oldest entries are dropped past this, so the map never grows without bound. */
export const MAX_PLACES = 200

function storage(): Storage | null {
  return deviceStorage()
}

function readPlaces(): Record<string, ConceptPlace> {
  try {
    const raw = storage()?.getItem(deviceStorageKeys.learnPlaces.name)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, ConceptPlace>) : {}
  } catch {
    // best-effort: a local UI preference: an unreadable place reads as none
    return {}
  }
}

function isPlace(value: unknown): value is ConceptPlace {
  if (!value || typeof value !== 'object') return false
  const place = value as Partial<ConceptPlace>
  return (place.tab === 'read' || place.tab === 'see' || place.tab === 'run') && typeof place.scrollTop === 'number' && Number.isFinite(place.scrollTop)
}

export function loadConceptPlace(conceptId: string): ConceptPlace | null {
  const place = readPlaces()[conceptId]
  return isPlace(place) ? place : null
}

export function saveConceptPlace(conceptId: string, place: ConceptPlace): void {
  try {
    const places = readPlaces()
    delete places[conceptId]
    places[conceptId] = { tab: place.tab, scrollTop: Math.max(0, Math.round(place.scrollTop)) }
    const ids = Object.keys(places)
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_PLACES))) delete places[id]
    storage()?.setItem(deviceStorageKeys.learnPlaces.name, JSON.stringify(places))
  } catch {
    // best-effort: a local UI preference: storage unavailable, forgetting the place is harmless
  }
}

/** The nearest ancestor that actually scrolls vertically (the panel body), or null. */
export function scrollParentOf(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null
  while (node) {
    const overflowY = typeof window !== 'undefined' ? window.getComputedStyle(node).overflowY : ''
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
    node = node.parentElement
  }
  return null
}
