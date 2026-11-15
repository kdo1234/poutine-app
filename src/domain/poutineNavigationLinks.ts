import { kindFromObjectReferenceId, objectReferenceTargetFromUrl, type ObjectReferenceLinkKind } from './objectReferenceLinks'

/**
 * One owner for `poutine://` link parsing on the navigation side (iOS App
 * Shortcuts, widgets, Share-received links) — mirrors how
 * `objectReferenceLinks.ts` is the one owner for `poutine://object/<id>`
 * links embedded in markdown. Reused by both the native-bridge listener
 * (src/platform/iosNativeBridge.ts) and its guard test
 * (src/tests/ios-navigation-shortcuts-guard.test.ts), so a new App Shortcut
 * that opens an unhandled `poutine://` link is caught at test time instead
 * of silently doing nothing on a phone.
 */

export type PoutineTaskLinkFilter = 'today' | 'urgent'

export type PoutineNavigationTarget =
  /** `vaultId`: the vault the link names, or null for a link that names none (it opens in the current vault). */
  | { type: 'object'; id: string; kind: ObjectReferenceLinkKind; vaultId: string | null }
  | { type: 'tasks'; filter: PoutineTaskLinkFilter | undefined }
  | { type: 'unknown'; url: string }

const validTaskLinkFilters = new Set<PoutineTaskLinkFilter>(['today', 'urgent'])

/**
 * Hosts that a `poutine://` link can legitimately use without this parser
 * knowing about them, because something else already owns them end to end:
 * capture links (`poutine://capture/...`) are handled natively
 * (`CaptureAppIntegration.handle`) or by `QuickCaptureLauncher` through
 * `subscribePoutineDeepLink` (Q1), never by the navigation pipeline this
 * module feeds. The source guard test uses this to avoid flagging those.
 */
export const poutineLinksHandledElsewhere = new Set(['capture'])

function isTaskLinkFilter(value: string | null): value is PoutineTaskLinkFilter {
  return value !== null && validTaskLinkFilters.has(value as PoutineTaskLinkFilter)
}

export function parsePoutineNavigationLink(rawUrl: string): PoutineNavigationTarget {
  const object = objectReferenceTargetFromUrl(rawUrl)
  if (object) {
    const kind = kindFromObjectReferenceId(object.id)
    if (!kind) return { type: 'unknown', url: rawUrl }
    return { type: 'object', id: object.id, kind, vaultId: object.vaultId }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { type: 'unknown', url: rawUrl }
  }
  if (parsed.protocol !== 'poutine:') return { type: 'unknown', url: rawUrl }

  const host = parsed.hostname
  if (host === 'tasks') {
    const filterParam = parsed.searchParams.get('filter')
    return { type: 'tasks', filter: isTaskLinkFilter(filterParam) ? filterParam : undefined }
  }

  return { type: 'unknown', url: rawUrl }
}
