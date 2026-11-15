import { ThreadPrimitive } from '@assistant-ui/react'
import { useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { chatScrollMetrics, recordChatScrollDiagnostic } from './chatScrollDiagnostics'
import {
  chatUnmeasuredFallbackRows,
  chatVirtualScrollHeight,
  defaultChatMessageEstimateRowHeight,
  defaultChatMessageOverscan,
  shouldAutoLoadOlderMessages,
} from './chatMessageVirtualListModel'
import { renderedRowIndexes, type ListWindowRange as ChatVirtualWindowRange } from './listWindowModel'
import { TextButton } from './TextButton'
import { useListWindow } from './useListWindow'

type ChatMessageVirtualListProps = {
  count: number
  messageIds: readonly string[]
  scrollRef: RefObject<HTMLDivElement | null>
  hasOlder: boolean
  loadingOlder: boolean
  onLoadOlder: () => unknown
  onLayoutChange?: () => void
  components: Parameters<typeof ThreadPrimitive.MessageByIndex>[0]['components']
  estimateRowHeight?: number
  bottomInset?: number
  overscan?: number
  virtualize?: boolean
}

export function ChatMessageVirtualList({
  count,
  messageIds,
  scrollRef,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  onLayoutChange,
  components,
  estimateRowHeight = defaultChatMessageEstimateRowHeight,
  bottomInset = 0,
  overscan = defaultChatMessageOverscan,
  virtualize = true,
}: ChatMessageVirtualListProps) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const loadingRequestRef = useRef(false)
  const observedScrollRef = useRef(false)
  const previousScrollTopRef = useRef(0)
  const lastScrollTopRef = useRef(0)
  const previousCountRef = useRef(count)
  const previousRangeRef = useRef<ChatVirtualWindowRange | null>(null)
  const previousVirtualizedRef = useRef<boolean | null>(null)
  const rowKeys = useMemo(
    () => messageIds.length === count ? messageIds : Array.from({ length: count }, (_, index) => messageIds[index] ?? String(index)),
    [count, messageIds],
  )
  const { windowed: canVirtualize, range, pinned, starts, totalHeight, viewport, measureRow } = useListWindow({
    scrollRef,
    listRef,
    keys: rowKeys,
    estimateRowHeight,
    overscan,
    enabled: virtualize,
    unmeasured: { from: 'tail', rows: chatUnmeasuredFallbackRows },
    onScroll: (element) => {
      observedScrollRef.current = true
      previousScrollTopRef.current = lastScrollTopRef.current
      lastScrollTopRef.current = element.scrollTop
      recordChatScrollDiagnostic('native_scroll_event', {
        previousScrollTop: Math.round(previousScrollTopRef.current),
        nextScrollTop: Math.round(element.scrollTop),
        metrics: chatScrollMetrics(element),
      }, { throttleMs: 250, key: 'native_scroll_event' })
    },
    onViewportChange: (next, element) => {
      recordChatScrollDiagnostic('virtual_viewport_update', {
        metrics: chatScrollMetrics(element),
        viewport: { scrollTop: Math.round(next.scrollTop), height: Math.round(next.height) },
      }, { throttleMs: 500, key: 'virtual_viewport_update' })
    },
    onRowHeightChange: (change) => {
      recordChatScrollDiagnostic('row_height_measured', {
        messageId: change.key,
        index: change.index,
        rowTop: Math.round(change.rowTop),
        previousHeight: Math.round(change.previousHeight),
        nextHeight: Math.round(change.nextHeight),
        delta: Math.round(change.nextHeight - change.previousHeight),
        adjustedScrollTop: Math.round(change.adjustedScrollTop),
        metrics: chatScrollMetrics(scrollRef.current),
      }, { throttleMs: 200, key: `row_height_measured:${change.key}` })
      if (Math.abs(change.adjustedScrollTop - change.scrollTop) < 1) return
      recordChatScrollDiagnostic('scroll_anchor_adjusted_for_row_height', {
        messageId: change.key,
        index: change.index,
        previousScrollTop: Math.round(change.scrollTop),
        nextScrollTop: Math.round(change.adjustedScrollTop),
        previousHeight: Math.round(change.previousHeight),
        nextHeight: Math.round(change.nextHeight),
        metrics: chatScrollMetrics(scrollRef.current),
      })
      lastScrollTopRef.current = change.adjustedScrollTop
    },
  })
  const reservedBottomInset = Math.max(0, Number.isFinite(bottomInset) ? bottomInset : 0)
  const totalScrollHeight = chatVirtualScrollHeight({ totalHeight, bottomInset: reservedBottomInset })
  const topSpacer = starts[range.start] ?? 0
  const bottomSpacer = Math.max(0, totalScrollHeight - (starts[range.end] ?? totalHeight))

  useEffect(() => {
    const previousCount = previousCountRef.current
    if (previousCount !== count) {
      recordChatScrollDiagnostic('message_count_changed', {
        previousCount,
        nextCount: count,
        added: count - previousCount,
        firstVisibleIndex: range.start,
        lastVisibleIndex: Math.max(range.start, range.end - 1),
        messageIdsTail: messageIds.slice(Math.max(0, messageIds.length - 5)),
        metrics: chatScrollMetrics(scrollRef.current),
      })
      previousCountRef.current = count
    }
  }, [count, messageIds, range.end, range.start, scrollRef])

  useEffect(() => {
    const previousVirtualized = previousVirtualizedRef.current
    if (previousVirtualized !== canVirtualize) {
      recordChatScrollDiagnostic('virtualization_state_changed', {
        previousVirtualized,
        nextVirtualized: canVirtualize,
        requestedVirtualize: virtualize,
        hasResizeObserver: typeof ResizeObserver !== 'undefined',
        count,
        metrics: chatScrollMetrics(scrollRef.current),
      })
      previousVirtualizedRef.current = canVirtualize
    }
  }, [canVirtualize, count, scrollRef, virtualize])

  useEffect(() => {
    const previousRange = previousRangeRef.current
    if (!previousRange || previousRange.start !== range.start || previousRange.end !== range.end) {
      recordChatScrollDiagnostic('virtual_range_changed', {
        previousRange,
        nextRange: range,
        topSpacer: Math.round(topSpacer),
        bottomSpacer: Math.round(bottomSpacer),
        totalHeight: Math.round(totalHeight),
        visibleMessageIds: messageIds.slice(range.start, range.end),
        metrics: chatScrollMetrics(scrollRef.current),
      }, { throttleMs: 120, key: 'virtual_range_changed' })
      previousRangeRef.current = range
    }
  }, [bottomSpacer, messageIds, range, scrollRef, topSpacer, totalHeight])

  useEffect(() => {
    if (!observedScrollRef.current) return
    if (!shouldAutoLoadOlderMessages({
      hasOlder,
      loadingOlder,
      requestInFlight: loadingRequestRef.current,
      scrollTop: viewport.scrollTop,
      previousScrollTop: previousScrollTopRef.current,
    })) return
    recordChatScrollDiagnostic('load_older_triggered_by_scroll', {
      scrollTop: Math.round(viewport.scrollTop),
      previousScrollTop: Math.round(previousScrollTopRef.current),
      hasOlder,
      loadingOlder,
      requestInFlight: loadingRequestRef.current,
      metrics: chatScrollMetrics(scrollRef.current),
    })
    loadingRequestRef.current = true
    void Promise.resolve(onLoadOlder()).finally(() => {
      loadingRequestRef.current = false
      recordChatScrollDiagnostic('load_older_finished', {
        metrics: chatScrollMetrics(scrollRef.current),
      })
    })
  }, [hasOlder, loadingOlder, onLoadOlder, scrollRef, viewport.scrollTop])

  useEffect(() => {
      recordChatScrollDiagnostic('virtual_layout_snapshot', {
        count,
        range,
        topSpacer: Math.round(topSpacer),
        bottomSpacer: Math.round(bottomSpacer),
        totalHeight: Math.round(totalHeight),
        reservedBottomInset: Math.round(reservedBottomInset),
        totalScrollHeight: Math.round(totalScrollHeight),
        viewport: {
          scrollTop: Math.round(viewport.scrollTop),
          height: Math.round(viewport.height),
      },
      metrics: chatScrollMetrics(scrollRef.current),
    }, { throttleMs: 500, key: 'virtual_layout_snapshot' })
  }, [bottomSpacer, count, range, range.end, range.start, reservedBottomInset, scrollRef, topSpacer, totalHeight, totalScrollHeight, viewport.height, viewport.scrollTop])

  useEffect(() => {
    // Notify only on CONTENT layout changes — message count and measured total height. Do NOT
    // depend on range.start/range.end: those shift on every scroll, so including them made a
    // scroll fire onLayoutChange → markMessageLayoutChanged → scroll-to-bottom → scroll … an
    // infinite refresh+scroll loop (and the constant re-render churned memory).
    onLayoutChange?.()
  }, [count, onLayoutChange, totalScrollHeight])

  return (
    <div ref={listRef} className="chat-message-virtual-list" data-virtualized={canVirtualize || undefined}>
      {hasOlder ? (
        <TextButton className="button-subtle chat-load-older" disabled={loadingOlder} onClick={() => void onLoadOlder()}>
          {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
        </TextButton>
      ) : null}
      {!canVirtualize ? Array.from({ length: count }, (_, index) => (
        <div key={messageIds[index] ?? String(index)} className="chat-message-virtual-row motion-enter-row" data-motion-key={`message:${messageIds[index] ?? String(index)}`}>
          <ThreadPrimitive.MessageByIndex index={index} components={components} />
        </div>
      )) : null}
      {canVirtualize ? (
        <div className="chat-message-virtual-stage" style={{ height: totalScrollHeight }}>
          {renderedRowIndexes(range, pinned).map((index) => {
            const messageId = messageIds[index] ?? String(index)
            return (
              <MeasuredMessageRow key={messageId} index={index} messageId={messageId} top={starts[index] ?? 0} measureRef={measureRow(messageId)}>
                <ThreadPrimitive.MessageByIndex index={index} components={components} />
              </MeasuredMessageRow>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function MeasuredMessageRow({ index, messageId, top, measureRef, children }: { index: number; messageId: string; top: number; measureRef: (element: HTMLElement | null) => (() => void) | undefined; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    recordChatScrollDiagnostic('virtual_row_mounted', {
      messageId,
      index,
      height: Math.round(element.getBoundingClientRect().height),
      metrics: chatScrollMetrics(element.closest<HTMLElement>('.messages')),
    }, { throttleMs: 200, key: `virtual_row_mounted:${messageId}` })
    return () => {
      recordChatScrollDiagnostic('virtual_row_unmounted', {
        messageId,
        index,
        metrics: chatScrollMetrics(element.closest<HTMLElement>('.messages')),
      }, { throttleMs: 200, key: `virtual_row_unmounted:${messageId}` })
    }
  }, [index, messageId])
  const setRef = (element: HTMLDivElement | null) => {
    ref.current = element
    return measureRef(element)
  }
  return <div ref={setRef} className="chat-message-virtual-row motion-enter-row" data-motion-key={`message:${messageId}`} style={{ top }}>{children}</div>
}
