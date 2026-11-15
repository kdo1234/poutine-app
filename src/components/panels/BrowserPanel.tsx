import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { InlineNotice } from '../InlineNotice'
import { errorMessage } from '../../domain/errors.ts'
import { isEnterKey } from '../../app/keyboardMatch'
import { ArrowLeft, ArrowRight, Globe, History, Scissors, Trash2, X } from 'lucide-react'
import { RefreshActionIcon } from '../ActionIcons'
import type { RenderPanelShell } from '../../app/renderPanelShell'
import {
  browserPanelChromeReducer,
  browserViewShouldBeVisible,
  initialBrowserPanelChromeState,
  submitBrowserAddress,
} from '../../app/browserPanelModel'
import { useNativeOverlayOpen } from '../../app/nativeOverlayRegistry'
import type { WorkspacePanel } from '../../app/types'
import { platformApi, platformMethod } from '../../platform/platformApi'
import { ActionIconButton } from '../ActionIconButton'
import { SearchInput } from '../SearchInput'
import { TextButton } from '../TextButton'
import { formatLocalDate } from '../../domain/dateDisplay'
import { useOptionalMountedVaults } from '../../app/contexts/MountedVaultsContext'
import { VaultDestinationField } from '../VaultDestinationField'
import { TextInput } from '../TextInput'
import { publishAppNotice, reportUiPromiseFailure } from '../../app/appNoticeStore'
import { alreadyClippedNotice } from '../../domain/appNotices'
import { useLatestAsync } from '../../app/useLatestAsync'
import { AsyncState } from '../AsyncState'
import { EmptyState } from '../FormAtoms'

export interface BrowserPanelDeps {
  updateBrowserPanel: (panelId: string, patch: { url?: string; title?: string }) => void
  renderPanelShell: RenderPanelShell
}

type BrowserPanelRecord = Extract<WorkspacePanel, { type: 'browser' }>

/**
 * In-app browser panel chrome (docs/in-app-browser-design.md). The page is a
 * main-process WebContentsView; this component owns the address bar,
 * back/forward/reload, Clip, the History view, and streams the body rect to
 * the host. Mount shows the view, unmount hides it; destruction happens when
 * the panel closes (browserPanelLifecycle).
 */
export function BrowserPanel({ panel, deps }: { panel: BrowserPanelRecord; deps: BrowserPanelDeps }) {
  const api = platformApi()
  const available = Boolean(api?.browserEnsure)
  const [chrome, dispatch] = useReducer(browserPanelChromeReducer, panel.url ?? '', initialBrowserPanelChromeState)
  const [historyQuery, setHistoryQuery] = useState('')
  const [clipError, setClipError] = useState('')
  const [clipStatus, setClipStatus] = useState<'idle' | 'clipping' | 'clipped' | 'failed'>('idle')
  const [clearHistoryArmed, setClearHistoryArmed] = useState(false)
  // The chooser appears only with two or more ready vaults (default: the primary).
  // The resolved id is still sent when nothing can be picked — one ready vault, or a
  // primary that is not ready — so main does not re-read the window session vault or
  // lastActiveVaultId after the click and land the clip in a vault that changed (APP-2).
  const mountedVaults = useOptionalMountedVaults()
  const clipDestinations = (mountedVaults?.mounted ?? []).filter((vault) => vault.status === 'ready').map((vault) => ({ vaultId: vault.vaultId, name: vault.name }))
  const [clipVaultChoice, setClipVaultChoice] = useState('')
  const clipVaultId = clipDestinations.some((vault) => vault.vaultId === clipVaultChoice)
    ? clipVaultChoice
    : mountedVaults?.mounted.find((vault) => vault.primary)?.vaultId ?? ''
  const clipTargetVaultId = clipVaultId || (clipDestinations.length === 1 ? clipDestinations[0]?.vaultId ?? '' : '') || panel.vaultId
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const addressInputRef = useRef<HTMLInputElement | null>(null)
  const panelId = panel.id
  const historyOpen = chrome.view === 'history'
  const overlayOpen = useNativeOverlayOpen()
  const viewVisible = browserViewShouldBeVisible({
    available,
    historyOpen,
    overlayOpen,
    url: chrome.url,
    blockedUrl: chrome.blockedUrl,
  })

  // View lifecycle: ensure + subscribe on mount, hide on unmount.
  useEffect(() => {
    if (!available) return
    const hostApi = platformApi()
    let cancelled = false
    const pending = hostApi?.browserEnsure?.(panelId, panel.url)
    if (pending !== undefined) void (async () => {
      try {
        const state = await pending
        if (state && !cancelled) dispatch({ type: 'host-state', state })
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    const unsubscribe = hostApi?.onBrowserPageEvent?.((state) => {
      if (state.panelId === panelId) dispatch({ type: 'host-state', state })
    })
    return () => {
      cancelled = true
      unsubscribe?.()
      void hostApi?.browserSetVisible?.(panelId, false)
    }
    // panel.url is only the initial url; later navigation flows through events.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [available, panelId])

  // ⌘L in the page (SM2): main hands focus back to the app window and names this panel.
  useEffect(() => platformMethod('onBrowserFocusAddress')?.((targetPanelId) => {
    if (targetPanelId === panelId) addressInputRef.current?.focus()
  }), [panelId])

  // Rect sync: report the surface's bounding rect to the host while visible.
  useEffect(() => {
    if (!viewVisible) return
    const hostApi = platformApi()
    const element = surfaceRef.current
    if (!element || !hostApi?.browserSetBounds) return
    let frame = 0
    const reportBounds = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        void hostApi.browserSetBounds?.(panelId, { x: rect.x, y: rect.y, width: rect.width, height: rect.height })
      })
    }
    void hostApi.browserSetVisible?.(panelId, true)
    reportBounds()
    const observer = new ResizeObserver(reportBounds)
    observer.observe(element)
    window.addEventListener('resize', reportBounds)
    document.addEventListener('scroll', reportBounds, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', reportBounds)
      document.removeEventListener('scroll', reportBounds, true)
      window.cancelAnimationFrame(frame)
      void hostApi.browserSetVisible?.(panelId, false)
    }
  }, [viewVisible, panelId])

  // Keep the panel record's url/title fresh for tab titles + layout restore.
  const { updateBrowserPanel } = deps
  useEffect(() => {
    if (!chrome.url) return
    updateBrowserPanel(panelId, { url: chrome.url, title: chrome.title })
  }, [chrome.url, chrome.title, panelId, updateBrowserPanel])

  // A slower search for an earlier query must not replace the rows for the query now shown.
  const history = useLatestAsync(
    historyOpen ? async () => {
      const result = await platformMethod('browserHistorySearch')?.(historyQuery, 50)
      return result?.ok ? result.rows : []
    } : null,
    [historyOpen, historyQuery],
    { debounceMs: 250, keepPrevious: true },
  )

  if (!historyOpen && clearHistoryArmed) setClearHistoryArmed(false)

  async function clearHistory() {
    if (!clearHistoryArmed) {
      setClearHistoryArmed(true)
      return
    }
    setClearHistoryArmed(false)
    await platformMethod('browserHistoryClear')?.().catch(reportUiPromiseFailure)
    history.retry()
  }

  const navigateTo = useCallback((url: string) => {
    dispatch({ type: 'address-submitted', url })
    void platformMethod('browserNavigate')?.(panelId, url)
  }, [panelId])

  function submitAddress() {
    const resolved = submitBrowserAddress(chrome)
    if (resolved) navigateTo(resolved.url)
  }

  async function clipPage() {
    if (clipStatus === 'clipping') return
    setClipStatus('clipping')
    let clipped = false
    let failure = ''
    try {
      const result = await platformMethod('browserClip')?.(panelId, clipTargetVaultId ? { vaultId: clipTargetVaultId } : undefined)
      clipped = result?.ok === true
      if (result?.reclipped && result.noteId) publishAppNotice(alreadyClippedNotice(result.noteId))
    } catch (error) {
      failure = errorMessage(error)
    }
    setClipError(failure)
    setClipStatus(clipped ? 'clipped' : 'failed')
    window.setTimeout(() => setClipStatus('idle'), 2500)
  }

  const headerActions = available ? (
    <>
      <ActionIconButton
        variant="panel"
        label={historyOpen ? 'Hide browsing history' : 'Show browsing history'}
        data-tooltip={historyOpen ? 'Back to page' : 'History'}
        className={historyOpen ? 'button-selected' : undefined}
        onClick={() => dispatch({ type: 'view-changed', view: historyOpen ? 'page' : 'history' })}
      >
        <History size={14} />
      </ActionIconButton>
      <ActionIconButton
        variant="panel"
        label="Save page as a source"
        data-tooltip={clipStatus === 'clipped' ? 'Saved as a source' : clipStatus === 'failed' ? (clipError ? `Unable to save the page: ${clipError}` : 'Unable to save the page') : 'Save as a source'}
        disabled={!chrome.url || clipStatus === 'clipping'}
        onClick={() => void clipPage()}
      >
        <Scissors size={14} />
      </ActionIconButton>
    </>
  ) : undefined

  const body = !available ? (
    <div className="screen-content browser-unavailable" role="note">
      The in-app browser is available in the desktop app only.
    </div>
  ) : historyOpen ? (
    <div className="browser-history">
      <div className="browser-history-toolbar">
        <SearchInput
          className="browser-history-search"
          label="Search browsing history"
          placeholder="Search history"
          value={historyQuery}
          onChange={setHistoryQuery}
        />
        <TextButton
          icon={<Trash2 size={14} />}
          variant={clearHistoryArmed ? 'danger' : 'default'}
          onClick={() => void clearHistory()}
        >
          {clearHistoryArmed ? 'Clear History' : 'Clear browsing data'}
        </TextButton>
      </div>
      <div className="browser-history-list" role="list" aria-label="Browsing history">
        <AsyncState load={history} what="browsing history" isEmpty={(rows) => rows.length === 0} empty={<EmptyState className="browser-history-empty">No history yet</EmptyState>}>
          {(rows) => rows.map((row) => (
            <TextButton
              key={`${row.url}:${row.visitedAt}`}
              role="listitem"
              className="browser-history-row"
              unwrappedChildren
              onClick={() => navigateTo(row.url)}
            >
              <span className="browser-history-row-title">{row.title || row.url}</span>
              <small className="browser-history-row-meta">
                {row.url}
                {row.visitedAt ? ` · ${formatLocalDate(row.visitedAt, 'dateTime')}` : ''}
              </small>
            </TextButton>
          ))}
        </AsyncState>
      </div>
    </div>
  ) : (
    <div ref={surfaceRef} className="browser-view-surface" aria-label="Embedded web page">
      {chrome.blockedUrl ? (
        <InlineNotice className="browser-blocked-notice">Only http and https pages can be opened here.</InlineNotice>
      ) : !chrome.url ? (
        <EmptyState className="browser-empty-state">Enter a URL or search above to start browsing.</EmptyState>
      ) : null}
    </div>
  )

  const toolbar = available ? (
    <div className="browser-toolbar" role="toolbar" aria-label="Browser controls">
      <ActionIconButton variant="panel" label="Go back" data-tooltip="Back" disabled={!chrome.canGoBack} onClick={() => void platformMethod('browserGoBack')?.(panelId)}>
        <ArrowLeft data-directional size={14} />
      </ActionIconButton>
      <ActionIconButton variant="panel" label="Go forward" data-tooltip="Forward" disabled={!chrome.canGoForward} onClick={() => void platformMethod('browserGoForward')?.(panelId)}>
        <ArrowRight data-directional size={14} />
      </ActionIconButton>
      {chrome.loading ? (
        <ActionIconButton variant="panel" label="Stop loading" data-tooltip="Stop" onClick={() => void platformMethod('browserStop')?.(panelId)}>
          <X size={14} />
        </ActionIconButton>
      ) : (
        <ActionIconButton variant="panel" label="Reload page" data-tooltip="Reload" disabled={!chrome.url} onClick={() => void platformMethod('browserReload')?.(panelId)}>
          <RefreshActionIcon size={14} />
        </ActionIconButton>
      )}
      <TextInput
        ref={addressInputRef}
        controlClassName="field-control text-input-control browser-address-input"
        label="Address or search"
        placeholder="Enter URL or search"
        value={chrome.addressDraft}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        blurOnEnter={false}
        onFocus={(event) => {
          dispatch({ type: 'address-focused' })
          event.currentTarget.select()
        }}
        onBlur={() => dispatch({ type: 'address-blurred' })}
        onChange={(value) => dispatch({ type: 'address-changed', value })}
        onKeyDown={(event) => {
          if (!isEnterKey(event)) return
          event.preventDefault()
          submitAddress()
          event.currentTarget.blur()
        }}
      />
      <VaultDestinationField
        label="Clip to vault"
        className="browser-clip-destination"
        destinations={clipDestinations}
        value={clipVaultId}
        onChange={setClipVaultChoice}
      />
      {headerActions}
    </div>
  ) : null

  return deps.renderPanelShell(
    panel,
    chrome.title || panel.title || 'Browser',
    <Globe size={14} />,
    <section className="browser-panel-body">
      {toolbar}
      {body}
    </section>,
    undefined,
    undefined,
    // History and Clip live at the end of the browser toolbar (spaced like its other
    // buttons) rather than in the shell's floating top-right anchor, which sat on the
    // address field with the two buttons touching.
    undefined,
    chrome.loading ? <span className="browser-loading-meta">Loading…</span> : undefined,
    true,
    { bodyRole: 'tool', bodyClassName: 'panel-body-fill-surface' },
  )
}
