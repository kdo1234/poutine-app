import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { currentMobileKeyboardState, startMobileKeyboardInsets, subscribeMobileKeyboardInsets } from '../platform/mobileKeyboardInsets'
import { AppShellLayer } from './overlayPortal'
import type { MarkdownCommandId } from './MarkdownBodyEditorModel'
import { noteChromeGroups, noteKeyboardToolbarBottom, type NoteChromeSurface } from './noteEditorChromeModel'

/**
 * The keyboard pill and bottom bar (N1; docs/ui-component-strategy.md "Note Editor Toolbar"):
 * the note toolbar for a narrow screen (iPhone, an iPad in a narrow window). Loaded lazily by
 * `MarkdownToolbar` for the `'pill'` toolbar only.
 *
 * - The pill floats above the keyboard while the editor has focus; in a table cell it holds the
 *   row and column commands, in the markdown source view only the Source toggle.
 * - The bottom bar is the thumb-reachable bar while the keyboard is hidden.
 *
 * This component only places them and picks the surface: every button, menu and command is the
 * toolbar's (`renderItem`), the same ones the top toolbar shows.
 */

export type NoteEditorChromeProps = {
  /** The editor root (`.markdown-body-editor`): focus and selection inside it drive the chrome. */
  editorRoot: HTMLElement | null
  disabled?: boolean
  /** The markdown source view is showing: the pill offers only the Source toggle. */
  sourceMode: boolean
  /** Draws one command's button (or its control: dictation, Contents); null leaves it out. */
  renderItem: (id: MarkdownCommandId) => ReactNode
  /** A sheet or popover of the toolbar is open: the pill and bottom bar step aside. */
  covered?: boolean
}

function useKeyboardState() {
  useEffect(() => startMobileKeyboardInsets(), [])
  return useSyncExternalStore(subscribeMobileKeyboardInsets, currentMobileKeyboardState)
}

/** Re-renders on visual viewport changes (keyboard, suggestions bar, page scroll inside the viewport). */
function useVisualViewport() {
  const [viewport, setViewport] = useState(() => (window.visualViewport ? { height: window.visualViewport.height, offsetTop: window.visualViewport.offsetTop } : null))
  useEffect(() => {
    const target = window.visualViewport
    if (!target) return undefined
    const update = () => setViewport({ height: target.height, offsetTop: target.offsetTop })
    target.addEventListener('resize', update)
    target.addEventListener('scroll', update)
    return () => {
      target.removeEventListener('resize', update)
      target.removeEventListener('scroll', update)
    }
  }, [])
  return viewport
}

function elementOf(node: Node | null | undefined) {
  if (!node) return null
  return node instanceof Element ? node : node.parentElement
}

/** Whether the caret is in a table cell: the pill then offers the row and column commands. */
function caretInTable(root: HTMLElement | null) {
  const anchor = elementOf(document.getSelection()?.anchorNode)
  return Boolean(root && anchor && root.contains(anchor) && anchor.closest('td, th'))
}

/** Whether the caret (the editor's selection, kept after the keyboard is dismissed) is in a checklist item. */
function caretInChecklist(root: HTMLElement | null) {
  const anchor = elementOf(document.getSelection()?.anchorNode)
  return Boolean(root && anchor && root.contains(anchor) && anchor.closest('li[role="checkbox"]'))
}

/** Whether focus is inside the editor (typing), and whether the caret is in a table cell or a checklist item. */
function useEditorFocus(root: HTMLElement | null) {
  const [state, setState] = useState<{ focused: boolean; inTable: boolean; inChecklist: boolean }>({ focused: false, inTable: false, inChecklist: false })
  useEffect(() => {
    if (!root) return undefined
    const update = () => {
      const active = document.activeElement
      const focused = Boolean(active && root.contains(active) && active.closest('[contenteditable="true"]'))
      const inTable = focused && caretInTable(root)
      const inChecklist = caretInChecklist(root)
      setState((current) => (current.focused === focused && current.inTable === inTable && current.inChecklist === inChecklist ? current : { focused, inTable, inChecklist }))
    }
    update()
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    document.addEventListener('selectionchange', update)
    return () => {
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
      document.removeEventListener('selectionchange', update)
    }
  }, [root])
  return state
}

/**
 * Horizontal centre of the note's panel, within the screen: on iPad the pill and bottom bar sit
 * over the note, not the whole split view. The iPhone panel slides in with a transform, which no
 * resize reports: measured mid-slide, the pill and bar stayed shifted toward the screen's right
 * edge. The centre is measured again when the panel's slide ends.
 */
function usePanelCenter(root: HTMLElement | null) {
  const [center, setCenter] = useState<number | null>(null)
  useEffect(() => {
    const panel = root?.closest<HTMLElement>('.workspace-tab-panel') ?? root
    if (!panel) return undefined
    const update = () => {
      const rect = panel.getBoundingClientRect()
      const left = Math.max(rect.left, 0)
      const right = Math.min(rect.right, window.innerWidth)
      setCenter(right > left ? Math.round((left + right) / 2) : null)
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(panel)
    window.addEventListener('resize', update)
    panel.addEventListener('transitionend', update)
    panel.addEventListener('animationend', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      panel.removeEventListener('transitionend', update)
      panel.removeEventListener('animationend', update)
    }
  }, [root])
  return center
}

export function NoteEditorChrome({ editorRoot, disabled, sourceMode, renderItem, covered }: NoteEditorChromeProps) {
  const keyboard = useKeyboardState()
  const viewport = useVisualViewport()
  const { focused, inTable, inChecklist } = useEditorFocus(editorRoot)
  const center = usePanelCenter(editorRoot)
  const centerStyle: CSSProperties = center === null ? {} : { left: `${center}px` }
  const pillRef = useRef<HTMLDivElement | null>(null)
  const keyboardBottom = noteKeyboardToolbarBottom({ layoutHeight: window.innerHeight, keyboardHeight: keyboard.visible ? keyboard.height : 0, viewport })
  const surface: NoteChromeSurface = !focused ? 'bottom' : sourceMode ? 'pill-source' : inTable ? 'pill-table' : 'pill'

  // The editor keeps the caret above the pill: publish its height and offset.
  useEffect(() => {
    const root = document.documentElement
    const height = focused ? pillRef.current?.getBoundingClientRect().height ?? 0 : 0
    root.style.setProperty('--note-keyboard-toolbar-height', `${Math.round(height)}px`)
    root.style.setProperty('--note-keyboard-toolbar-bottom', `${keyboardBottom}px`)
    return () => {
      root.style.removeProperty('--note-keyboard-toolbar-height')
      root.style.removeProperty('--note-keyboard-toolbar-bottom')
    }
  }, [focused, keyboardBottom, surface])

  if (disabled || covered) return null
  const groups = noteChromeGroups(surface, inChecklist)
    .map((ids) => ids.map((id) => ({ id, node: renderItem(id) })).filter((item) => item.node !== null))
    .filter((items) => items.length > 0)
  const content = groups.map((items, index) => (
    <span key={items[0]?.id} className="note-chrome-group">
      {index > 0 ? <span className="markdown-toolbar-separator" aria-hidden="true" /> : null}
      {items.map((item) => <span key={item.id} className="note-chrome-item" data-command={item.id}>{item.node}</span>)}
    </span>
  ))

  return (
    <AppShellLayer>
      {surface === 'bottom' ? (
        <div className="note-bottom-toolbar" role="toolbar" aria-label="Note actions" style={centerStyle}>{content}</div>
      ) : (
        <div
          ref={pillRef}
          className="note-keyboard-toolbar"
          role="toolbar"
          aria-label="Formatting"
          data-mode={surface}
          style={{ '--note-keyboard-offset': `${keyboardBottom}px`, ...centerStyle } as CSSProperties}
        >
          {content}
        </div>
      )}
    </AppShellLayer>
  )
}
