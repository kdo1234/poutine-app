// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import {
  contextMenuActions,
  contextMenuTemplate,
  installContextMenu,
  openLinkCommand,
  type ContextMenuHost,
  type ContextMenuParamsLike,
} from './contextMenu'

function params(overrides: Partial<ContextMenuParamsLike> = {}): ContextMenuParamsLike {
  return {
    x: 10,
    y: 20,
    isEditable: false,
    selectionText: '',
    misspelledWord: '',
    dictionarySuggestions: [],
    linkURL: '',
    srcURL: '',
    mediaType: 'none',
    editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: false },
    ...overrides,
  }
}

function host(overrides: Partial<ContextMenuHost> = {}) {
  const commands: unknown[] = []
  const contents = {
    replaceMisspelling: vi.fn(),
    session: { addWordToSpellCheckerDictionary: vi.fn(() => true) },
    showDefinitionForSelection: vi.fn(),
    inspectElement: vi.fn(),
    copyImageAt: vi.fn(),
    downloadURL: vi.fn(),
    reload: vi.fn(),
    navigationHistory: { canGoBack: () => true, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() },
  }
  const value: ContextMenuHost = {
    surface: 'app',
    contents,
    platform: 'darwin',
    isPackaged: true,
    copyText: vi.fn(),
    sendCommand: (command) => { commands.push(command) },
    searchUrl: (text) => `https://duckduckgo.com/?q=${encodeURIComponent(text)}`,
    ...overrides,
  }
  return { host: value, contents, commands }
}

const labels = (template: MenuItemConstructorOptions[]) => template.map((item) => item.role ?? item.label ?? item.type)
const click = (template: MenuItemConstructorOptions[], label: string) => {
  const item = template.find((entry) => entry.label === label)
  if (!item?.click) throw new Error(`No ${label} item`)
  ;(item.click as () => void)()
}
const menuFor = (p: ContextMenuParamsLike, overrides: Partial<ContextMenuHost> = {}) => {
  const fixture = host(overrides)
  return { ...fixture, template: contextMenuTemplate(p, contextMenuActions(fixture.host, p)) }
}

describe('native context menu (SM1)', () => {
  it('keeps Cut, Copy, Paste and Select All for a selection in an editable field, after Look Up and the searches', () => {
    const { template } = menuFor(params({
      isEditable: true,
      selectionText: 'pancakes',
      editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
    }))
    expect(labels(template)).toEqual([
      'Look Up “pancakes”', 'Search the Web', 'Search Vault', 'separator', 'cut', 'copy', 'paste', 'selectAll',
    ])
    expect(template.find((item) => item.role === 'paste')?.enabled).toBe(true)
  })

  it('shows the edit items in an empty field, greyed where the field cannot do them', () => {
    const { template } = menuFor(params({ isEditable: true, editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: false } }))
    expect(labels(template)).toEqual(['cut', 'copy', 'paste', 'selectAll'])
    expect(template.map((item) => item.enabled)).toEqual([false, false, true, false])
  })

  it('offers the spelling suggestions first and replaces or learns the word', () => {
    const { template, contents } = menuFor(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'tech'] }))
    expect(labels(template).slice(0, 4)).toEqual(['the', 'tech', 'Learn Spelling', 'separator'])
    click(template, 'tech')
    click(template, 'Learn Spelling')
    expect(contents.replaceMisspelling).toHaveBeenCalledWith('tech')
    expect(contents.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith('teh')
    expect(labels(menuFor(params({ isEditable: true, misspelledWord: 'qzx' })).template)[0]).toBe('No Guesses Found')
  })

  it('searches the configured engine and the vault through app commands, and copies a plain selection', () => {
    const { template, commands } = menuFor(params({ selectionText: '  maple syrup ', editFlags: { canCut: false, canCopy: true, canPaste: false, canSelectAll: true } }), { platform: 'linux' })
    expect(labels(template)).toEqual(['Search the Web', 'Search Vault', 'separator', 'copy'])
    click(template, 'Search the Web')
    click(template, 'Search Vault')
    expect(commands).toEqual([
      { id: 'browser.open', url: 'https://duckduckgo.com/?q=maple%20syrup' },
      { id: 'search.vault', text: 'maple syrup' },
    ])
  })

  it('opens a web link in a new group, a poutine link in the app, and only copies one it cannot open', () => {
    const web = menuFor(params({ linkURL: 'https://example.com/a' }))
    expect(labels(web.template)).toEqual(['Open Link in New Group', 'Copy Link'])
    click(web.template, 'Open Link in New Group')
    click(web.template, 'Copy Link')
    expect(web.commands).toEqual([{ id: 'browser.open', url: 'https://example.com/a' }])
    expect(web.host.copyText).toHaveBeenCalledWith('https://example.com/a')
    expect(openLinkCommand('poutine://open/task/abc')).toEqual({ id: 'open.link', url: 'poutine://open/task/abc' })
    expect(labels(menuFor(params({ linkURL: 'file:///etc/passwd' })).template)).toEqual(['Copy Link'])
  })

  it('gives a browser page Back, Forward and Reload, and images Save, Copy and Copy Address', () => {
    const page = menuFor(params(), { surface: 'browser' })
    expect(labels(page.template)).toEqual(['Back', 'Forward', 'Reload'])
    expect(page.template.map((item) => item.enabled)).toEqual([true, false, undefined])
    click(page.template, 'Back')
    expect(page.contents.navigationHistory.goBack).toHaveBeenCalled()

    const image = menuFor(params({ mediaType: 'image', srcURL: 'https://example.com/a.png' }), { surface: 'browser' })
    expect(labels(image.template)).toEqual(['Save Image…', 'Copy Image', 'Copy Image Address'])
    click(image.template, 'Save Image…')
    click(image.template, 'Copy Image')
    expect(image.contents.downloadURL).toHaveBeenCalledWith('https://example.com/a.png')
    expect(image.contents.copyImageAt).toHaveBeenCalledWith(10, 20)
    // The app window has no page navigation or image saving.
    expect(menuFor(params({ mediaType: 'image', srcURL: 'https://example.com/a.png' })).template).toEqual([])
  })

  it('adds Inspect Element only to an unpackaged build', () => {
    const dev = menuFor(params(), { isPackaged: false })
    expect(labels(dev.template)).toEqual(['Inspect Element'])
    click(dev.template, 'Inspect Element')
    expect(dev.contents.inspectElement).toHaveBeenCalledWith(10, 20)
  })

  it('writes every item in Title Case (CW15)', () => {
    const all = [
      ...menuFor(params({ isEditable: true, misspelledWord: 'qzx', selectionText: 'x', linkURL: 'https://e.com' }), { isPackaged: false }).template,
      ...menuFor(params({ mediaType: 'image', srcURL: 'https://e.com/a.png' }), { surface: 'browser' }).template,
      ...menuFor(params(), { surface: 'browser' }).template,
    ]
    const minor = new Set(['for', 'in', 'to', 'the', 'a', 'an', 'of'])
    for (const label of all.map((item) => item.label).filter((value): value is string => Boolean(value) && !value!.includes('“'))) {
      const words = label.replace('…', '').split(' ')
      expect(words.every((word, index) => (index > 0 && minor.has(word)) || /^[A-Z]/.test(word)), label).toBe(true)
    }
  })

  it('shows the menu only when an item applies', () => {
    let listener: ((event: unknown, value: ContextMenuParams) => void) | undefined
    const show = vi.fn()
    installContextMenu({ on: (_event, next) => { listener = next } }, { actionsFor: (p) => contextMenuActions(host().host, p), show })
    listener?.({}, params() as ContextMenuParams)
    expect(show).not.toHaveBeenCalled()
    listener?.({}, params({ selectionText: 'x' }) as ContextMenuParams)
    expect(show).toHaveBeenCalledTimes(1)
  })
})
