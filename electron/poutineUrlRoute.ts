import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { parsePoutineNavigationLink } from '../src/domain/poutineNavigationLinks'
import { isMacShareWakeUrl } from './macShareQueue'

/** Longer than any link the app makes: a longer one is refused before it is parsed or sent. */
const maxPoutineUrlLength = 4096

export type PoutineUrlRoute =
  /** The Share extension's wake link: main reads the share folder. */
  | { type: 'share-wake' }
  /** Any other poutine:// link: a page parses and opens it (src/app/poutineNavigationHandler.ts). */
  | { type: 'open-link'; command: PoutineAppCommand; vaultId: string | null }

/** What main does with a `poutine://` link from macOS (`open-url`) or a second launch's argv; null: not one. */
export function poutineUrlRoute(url: string): PoutineUrlRoute | null {
  if (url.length > maxPoutineUrlLength || !url.startsWith('poutine:')) return null
  if (isMacShareWakeUrl(url)) return { type: 'share-wake' }
  const target = parsePoutineNavigationLink(url)
  return { type: 'open-link', command: { id: 'open.link', url }, vaultId: target.type === 'object' ? target.vaultId : null }
}

/** The `poutine://` link a second launch carried in its arguments, if any. */
export function poutineUrlFromArgv(argv: readonly string[]) {
  return argv.find((arg) => arg.startsWith('poutine://')) ?? null
}

/**
 * The window that opened the vault a link names, so the link opens there and not in a window of
 * another vault (which would refuse it with "This link is for <vault>"); null: no such window, or
 * a link that names no vault (it opens in the window the user last used).
 */
export async function windowShowingLinkVault<W>(windows: readonly W[], vaultId: string | null, openedVault: (win: W, vaultId: string) => Promise<boolean>) {
  if (!vaultId) return null
  for (const win of windows) {
    if (await openedVault(win, vaultId)) return win
  }
  return null
}
