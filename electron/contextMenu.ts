/**
 * The one native context menu (SM1): built in main from Electron's `context-menu` params, for
 * the app window and every browser panel. Spelling suggestions, Look Up, Cut/Copy/Paste and the
 * link and image items come from the params; the app adds Search the Web (the configured
 * engine) and Search Vault, and the browser panel adds Back, Forward and Reload. The app's own
 * row, tab and object menus stay in the renderer, which prevents the native one for them.
 * `webContents.on('context-menu'` lives only here (concern `context-menu-owner`).
 */
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import type { PoutineAppCommand } from '../src/platform/appCommandTypes'
import { sanitizeBrowserNavigationUrl } from '../src/domain/browserAddress'
import { poutineUrlRoute } from './poutineUrlRoute'

export type ContextMenuParamsLike = Pick<
  ContextMenuParams,
  'x' | 'y' | 'isEditable' | 'selectionText' | 'misspelledWord' | 'dictionarySuggestions' | 'linkURL' | 'srcURL' | 'mediaType'
> & { editFlags: Pick<ContextMenuParams['editFlags'], 'canCut' | 'canCopy' | 'canPaste' | 'canSelectAll'> }

/** What a menu item does. An action left out (undefined) leaves its item out. */
export type ContextMenuActions = {
  replaceMisspelling: (suggestion: string) => void
  learnSpelling: (word: string) => void
  /** macOS dictionary panel for the selection. */
  lookUp?: () => void
  copyText: (text: string) => void
  /** Opens a link in a browser panel in a new group; left out for a link the app can't open. */
  openLinkInNewGroup?: (url: string) => void
  searchWeb: (text: string) => void
  searchVault: (text: string) => void
  /** Browser panel images. */
  saveImage?: (url: string) => void
  copyImageAt?: (x: number, y: number) => void
  /** Browser panel page navigation. */
  navigation?: { canGoBack: boolean; canGoForward: boolean; back: () => void; forward: () => void; reload: () => void }
  /** Unpackaged builds only. */
  inspectAt?: (x: number, y: number) => void
}

const lookUpLabelLength = 24

function quoted(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return `“${oneLine.length > lookUpLabelLength ? `${oneLine.slice(0, lookUpLabelLength)}…` : oneLine}”`
}

function spellingItems(params: ContextMenuParamsLike, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  const word = params.misspelledWord
  if (!params.isEditable || !word) return []
  const suggestions: MenuItemConstructorOptions[] = params.dictionarySuggestions.length > 0
    ? params.dictionarySuggestions.map((suggestion) => ({ label: suggestion, click: () => actions.replaceMisspelling(suggestion) }))
    : [{ label: 'No Guesses Found', enabled: false }]
  return [...suggestions, { label: 'Learn Spelling', click: () => actions.learnSpelling(word) }]
}

function selectionItems(text: string, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  if (!text) return []
  return [
    ...(actions.lookUp ? [{ label: `Look Up ${quoted(text)}`, click: actions.lookUp }] : []),
    { label: 'Search the Web', click: () => actions.searchWeb(text) },
    { label: 'Search Vault', click: () => actions.searchVault(text) },
  ]
}

function linkItems(url: string, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  if (!url) return []
  const open = actions.openLinkInNewGroup
  return [
    ...(open ? [{ label: 'Open Link in New Group', click: () => open(url) }] : []),
    { label: 'Copy Link', click: () => actions.copyText(url) },
  ]
}

function imageItems(params: ContextMenuParamsLike, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  const { saveImage, copyImageAt } = actions
  if (params.mediaType !== 'image' || !params.srcURL || !saveImage || !copyImageAt) return []
  return [
    { label: 'Save Image…', click: () => saveImage(params.srcURL) },
    { label: 'Copy Image', click: () => copyImageAt(params.x, params.y) },
    { label: 'Copy Image Address', click: () => actions.copyText(params.srcURL) },
  ]
}

function editItems(params: ContextMenuParamsLike, text: string): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    return [
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ]
  }
  return text ? [{ role: 'copy', enabled: params.editFlags.canCopy }] : []
}

function navigationItems(params: ContextMenuParamsLike, text: string, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  const navigation = actions.navigation
  if (!navigation || params.isEditable || text || params.linkURL || params.mediaType === 'image') return []
  return [
    { label: 'Back', enabled: navigation.canGoBack, click: navigation.back },
    { label: 'Forward', enabled: navigation.canGoForward, click: navigation.forward },
    { label: 'Reload', click: navigation.reload },
  ]
}

/** The menu for one right-click: the groups that apply, separated; empty when none does. */
export function contextMenuTemplate(params: ContextMenuParamsLike, actions: ContextMenuActions): MenuItemConstructorOptions[] {
  const text = params.selectionText.trim()
  const inspect = actions.inspectAt
  const groups = [
    spellingItems(params, actions),
    navigationItems(params, text, actions),
    linkItems(params.linkURL, actions),
    imageItems(params, actions),
    selectionItems(text, actions),
    editItems(params, text),
    inspect ? [{ label: 'Inspect Element', click: () => inspect(params.x, params.y) }] : [],
  ].filter((group) => group.length > 0)
  return groups.flatMap((group, index) => (index === 0 ? group : [{ type: 'separator' as const }, ...group]))
}

export type ContextMenuContents = {
  on: (event: 'context-menu', listener: (event: unknown, params: ContextMenuParams) => void) => unknown
}

/**
 * Shows the native menu on every right-click in `contents` that the page did not take for its
 * own menu. `actionsFor` reads the live state (history, settings) at click time.
 */
export function installContextMenu(
  contents: ContextMenuContents,
  deps: { actionsFor: (params: ContextMenuParamsLike) => ContextMenuActions; show: (template: MenuItemConstructorOptions[]) => void },
): void {
  contents.on('context-menu', (_event, params) => {
    const template = contextMenuTemplate(params, deps.actionsFor(params))
    if (template.length > 0) deps.show(template)
  })
}

/** The Electron calls the menu needs from the right-clicked contents (a WebContents). */
type ContextMenuWebContents = {
  replaceMisspelling: (text: string) => void
  session: { addWordToSpellCheckerDictionary: (word: string) => boolean }
  showDefinitionForSelection: () => void
  inspectElement: (x: number, y: number) => void
  copyImageAt: (x: number, y: number) => void
  downloadURL: (url: string) => void
  reload: () => void
  navigationHistory: { canGoBack: () => boolean; canGoForward: () => boolean; goBack: () => void; goForward: () => void }
}

export type ContextMenuHost = {
  /** 'browser': a browser panel's page (images, Back/Forward/Reload); 'app': the app window. */
  surface: 'app' | 'browser'
  contents: ContextMenuWebContents
  platform: NodeJS.Platform
  isPackaged: boolean
  copyText: (text: string) => void
  /** Sends an app command to the window's renderer (src/app/appCommandRunner.ts). */
  sendCommand: (command: PoutineAppCommand) => void
  /** The configured search engine's URL for a query (ST8). */
  searchUrl: (text: string) => string | null
}

/** The command that opens a link in the app, or null when the app can't open it. */
export function openLinkCommand(url: string): PoutineAppCommand | null {
  const webUrl = sanitizeBrowserNavigationUrl(url)
  if (webUrl) return { id: 'browser.open', url: webUrl }
  const route = poutineUrlRoute(url)
  return route?.type === 'open-link' ? route.command : null
}

export function contextMenuActions(host: ContextMenuHost, params: ContextMenuParamsLike): ContextMenuActions {
  const { contents } = host
  const linkCommand = params.linkURL ? openLinkCommand(params.linkURL) : null
  const history = contents.navigationHistory
  return {
    replaceMisspelling: (suggestion) => contents.replaceMisspelling(suggestion),
    learnSpelling: (word) => { contents.session.addWordToSpellCheckerDictionary(word) },
    lookUp: host.platform === 'darwin' ? () => contents.showDefinitionForSelection() : undefined,
    copyText: host.copyText,
    openLinkInNewGroup: linkCommand ? () => host.sendCommand(linkCommand) : undefined,
    searchWeb: (text) => {
      const url = host.searchUrl(text)
      if (url) host.sendCommand({ id: 'browser.open', url })
    },
    searchVault: (text) => host.sendCommand({ id: 'search.vault', text }),
    ...(host.surface === 'browser'
      ? {
          saveImage: (url: string) => contents.downloadURL(url),
          copyImageAt: (x: number, y: number) => contents.copyImageAt(x, y),
          navigation: {
            canGoBack: history.canGoBack(),
            canGoForward: history.canGoForward(),
            back: () => history.goBack(),
            forward: () => history.goForward(),
            reload: () => contents.reload(),
          },
        }
      : {}),
    inspectAt: host.isPackaged ? undefined : (x, y) => contents.inspectElement(x, y),
  }
}
