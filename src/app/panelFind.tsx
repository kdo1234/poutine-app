import type { MutableRefObject } from 'react'
import { isEnterKey, isEscapeKey } from './keyboardMatch'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { NoteFindBar } from '../components/NoteFindBar'
import { TextInput } from '../components/TextInput'
import { platformMethod } from '../platform/platformApi'
import { noteFindFor } from './noteFind'
import { reportUiPromiseFailure } from './appNoticeStore'

export interface PanelFindContext {
  panelFindState: Record<string, { open: boolean; query: string }>
  setPanelFindState: (updater: (current: Record<string, { open: boolean; query: string }>) => Record<string, { open: boolean; query: string }>) => void
  panelFindInputRefs: MutableRefObject<Record<string, HTMLInputElement | null>>
}

/**
 * Finds in the panel's page. A browser panel's page is its own WebContentsView, so main
 * finds in it (browserFind); any other panel finds in the app window.
 */
export function runPageFind(query: string, backwards = false, panelId = '') {
  const needle = query.trim()
  if (!needle) return
  // A note searches in its editor. Return before browserFind so a note panel never
  // asks main to find in a page, and never falls through to window.find.
  if (panelId.startsWith('note:')) {
    const controller = noteFindFor(panelId)
    if (!controller) return
    if (controller.snapshot().query !== needle) controller.setQuery(needle)
    else controller.go(backwards)
    return
  }
  const browserFind = panelId ? platformMethod('browserFind') : undefined
  if (browserFind) {
    void (async () => {
      try {
        const result = await browserFind(panelId, needle, backwards)
        if (!result.ok) findInWindow(needle, backwards)
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    return
  }
  findInWindow(needle, backwards)
}

function findInWindow(needle: string, backwards: boolean) {
  const find = (window as Window & { find?: (text: string, caseSensitive?: boolean, backwards?: boolean, wrapAround?: boolean, wholeWord?: boolean, searchInFrames?: boolean, showDialog?: boolean) => boolean }).find
  find?.(needle, false, backwards, true, false, false, false)
}

export function makePanelFindHelpers(ctx: PanelFindContext) {
  function closePanelFind(panelId: string) {
    ctx.setPanelFindState((current) => ({ ...current, [panelId]: { open: false, query: current[panelId]?.query ?? '' } }))
    window.getSelection()?.removeAllRanges()
    void platformMethod('browserStopFind')?.(panelId)
  }

  function updatePanelFindQuery(panelId: string, query: string) {
    ctx.setPanelFindState((current) => ({ ...current, [panelId]: { open: true, query } }))
    // Notes set the in-editor query as you type. Next and previous are what move the match.
    if (panelId.startsWith('note:')) {
      noteFindFor(panelId)?.setQuery(query)
      return
    }
    window.requestAnimationFrame(() => runPageFind(query, false, panelId))
  }

  function renderPanelFindBar(panelId: string) {
    const state = ctx.panelFindState[panelId]
    if (!state?.open) return null
    if (panelId.startsWith('note:')) {
      return (
        <NoteFindBar
          panelId={panelId}
          query={state.query}
          onQuery={(query) => updatePanelFindQuery(panelId, query)}
          onClose={() => closePanelFind(panelId)}
        />
      )
    }
    return (
      <form
        className="panel-find-bar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          runPageFind(state.query, false, panelId)
        }}
      >
        <Search size={14} />
        <TextInput
          ref={(element) => {
            ctx.panelFindInputRefs.current[panelId] = element
          }}
          controlClassName="field-bare"
          label="Find in tab"
          blurOnEnter={false}
          value={state.query}
          onChange={(query) => updatePanelFindQuery(panelId, query)}
          onKeyDown={(event) => {
            if (isEscapeKey(event)) {
              event.preventDefault()
              closePanelFind(panelId)
            }
            if (isEnterKey(event)) {
              event.preventDefault()
              runPageFind(state.query, event.shiftKey, panelId)
            }
          }}
          placeholder="Find"
        />
        <button type="button" className="button-base button-icon-inline button-subtle" aria-label="Previous match" data-tooltip="Previous match" onClick={() => runPageFind(state.query, true, panelId)}>
          <ChevronUp size={14} />
        </button>
        <button type="button" className="button-base button-icon-inline button-subtle" aria-label="Next match" data-tooltip="Next match" onClick={() => runPageFind(state.query, false, panelId)}>
          <ChevronDown size={14} />
        </button>
        <button type="button" className="button-base button-icon-inline button-subtle button-x" aria-label="Close find" data-tooltip="Close find" onClick={() => closePanelFind(panelId)}>
          <X size={14} />
        </button>
      </form>
    )
  }

  return { closePanelFind, updatePanelFindQuery, renderPanelFindBar }
}
