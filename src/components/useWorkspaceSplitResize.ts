import type { MouseEvent, MutableRefObject, PointerEvent, RefObject, TouchEvent } from 'react'
import {
  clampWorkspaceSplitPercent,
  normalizeWorkspaceGroupShares,
  resizeWorkspaceGroupShares,
} from '../app/appState'
import { corePlatformApi } from '../platform/platformApi'
import type { PersistedTabLayout } from '../app/types'
import { logRuntimeError } from '../services/logger'

type WorkspaceSplitResize = {
  bounds: DOMRect
  dividerIndex: number
  pointerId: number
  startShares: number[]
  startX: number
} | null

export interface UseWorkspaceSplitResizeDeps {
  workspaceSplitPercent: number
  windowId: string
  vaultId: string
  workspaceTabGroupsRef: RefObject<HTMLDivElement | null>
  workspaceSplitResizeRef: MutableRefObject<WorkspaceSplitResize>
  setWorkspaceGroupShares: (shares: number[]) => void
  setWorkspaceSplitPercent: (percent: number) => void
  currentWorkspaceTabLayout: (groupShares?: number[]) => PersistedTabLayout
}

export function useWorkspaceSplitResize(deps: UseWorkspaceSplitResizeDeps) {
  const {
    workspaceSplitPercent,
    windowId,
    vaultId,
    workspaceTabGroupsRef,
    workspaceSplitResizeRef,
    setWorkspaceGroupShares,
    setWorkspaceSplitPercent,
    currentWorkspaceTabLayout,
  } = deps

  function persistWorkspaceLayout(nextShares: number[], finalPercent?: number) {
    void finalPercent
    if (!windowId) return
    void corePlatformApi()?.saveWindowTabLayout({
      sessionId: windowId,
      vaultId,
      layout: currentWorkspaceTabLayout(nextShares),
    }).catch((error: unknown) => logRuntimeError('window.tab_layout_save_failed', error))
  }

  function beginWorkspaceSplitResize(event: PointerEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) {
    event.preventDefault()
    event.stopPropagation()
    const groups = workspaceTabGroupsRef.current
    if (!groups) return
    const bounds = groups.getBoundingClientRect()
    if (bounds.width <= 0) return
    const startShares = normalizeWorkspaceGroupShares(shares, shares.length, workspaceSplitPercent)
    workspaceSplitResizeRef.current = { bounds, dividerIndex, pointerId: event.pointerId, startShares, startX: event.clientX }
    event.currentTarget.setPointerCapture?.(event.pointerId)

    const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
      moveEvent.preventDefault()
      const drag = workspaceSplitResizeRef.current
      if (!drag || drag.pointerId !== moveEvent.pointerId) return
      const deltaPercent = ((moveEvent.clientX - drag.startX) / drag.bounds.width) * 100
      const nextShares = resizeWorkspaceGroupShares(drag.startShares, drag.dividerIndex, deltaPercent)
      setWorkspaceGroupShares(nextShares)
      if (nextShares.length === 2) setWorkspaceSplitPercent(clampWorkspaceSplitPercent(nextShares[0] ?? 0))
    }
    const finish = (upEvent: globalThis.PointerEvent) => {
      upEvent.preventDefault()
      const drag = workspaceSplitResizeRef.current
      if (drag && drag.pointerId === upEvent.pointerId) {
        const deltaPercent = ((upEvent.clientX - drag.startX) / drag.bounds.width) * 100
        const nextShares = resizeWorkspaceGroupShares(drag.startShares, drag.dividerIndex, deltaPercent)
        setWorkspaceGroupShares(nextShares)
        if (nextShares.length === 2) {
          const finalPercent = clampWorkspaceSplitPercent(nextShares[0] ?? 0)
          setWorkspaceSplitPercent(finalPercent)
          persistWorkspaceLayout(nextShares, finalPercent)
        } else {
          persistWorkspaceLayout(nextShares)
        }
      }
      workspaceSplitResizeRef.current = null
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
    }
    const cancel = () => {
      workspaceSplitResizeRef.current = null
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
  }

  function beginWorkspaceSplitMouseResize(event: MouseEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) {
    if (workspaceSplitResizeRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const groups = workspaceTabGroupsRef.current
    if (!groups) return
    const bounds = groups.getBoundingClientRect()
    if (bounds.width <= 0) return
    const startShares = normalizeWorkspaceGroupShares(shares, shares.length, workspaceSplitPercent)
    const startX = event.clientX

    const updateFromClientX = (clientX: number) => {
      const deltaPercent = ((clientX - startX) / bounds.width) * 100
      const nextShares = resizeWorkspaceGroupShares(startShares, dividerIndex, deltaPercent)
      setWorkspaceGroupShares(nextShares)
      if (nextShares.length === 2) setWorkspaceSplitPercent(clampWorkspaceSplitPercent(nextShares[0] ?? 0))
      return nextShares
    }

    const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
      moveEvent.preventDefault()
      updateFromClientX(moveEvent.clientX)
    }

    const handleMouseUp = (upEvent: globalThis.MouseEvent) => {
      upEvent.preventDefault()
      const nextShares = updateFromClientX(upEvent.clientX)
      if (nextShares.length === 2) {
        const finalPercent = clampWorkspaceSplitPercent(nextShares[0] ?? 0)
        setWorkspaceSplitPercent(finalPercent)
        persistWorkspaceLayout(nextShares, finalPercent)
      } else {
        persistWorkspaceLayout(nextShares)
      }
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }

  function beginWorkspaceSplitTouchResize(event: TouchEvent<HTMLDivElement>, dividerIndex: number, shares: number[]) {
    if (event.touches.length !== 1) return
    event.preventDefault()
    event.stopPropagation()
    const groups = workspaceTabGroupsRef.current
    if (!groups) return
    const bounds = groups.getBoundingClientRect()
    if (bounds.width <= 0) return
    const touch = event.touches[0]
    if (!touch) return
    const identifier = touch.identifier
    const startShares = normalizeWorkspaceGroupShares(shares, shares.length, workspaceSplitPercent)
    const startX = touch.clientX

    const updateFromClientX = (clientX: number) => {
      const deltaPercent = ((clientX - startX) / bounds.width) * 100
      const nextShares = resizeWorkspaceGroupShares(startShares, dividerIndex, deltaPercent)
      setWorkspaceGroupShares(nextShares)
      if (nextShares.length === 2) setWorkspaceSplitPercent(clampWorkspaceSplitPercent(nextShares[0] ?? 0))
      return nextShares
    }

    const touchForEvent = (touches: TouchList) => Array.from(touches).find((item) => item.identifier === identifier)

    const handleTouchMove = (moveEvent: globalThis.TouchEvent) => {
      const activeTouch = touchForEvent(moveEvent.touches)
      if (!activeTouch) return
      moveEvent.preventDefault()
      updateFromClientX(activeTouch.clientX)
    }

    const finish = (endEvent: globalThis.TouchEvent) => {
      const endingTouch = touchForEvent(endEvent.changedTouches)
      if (!endingTouch) return
      endEvent.preventDefault()
      const nextShares = updateFromClientX(endingTouch.clientX)
      if (nextShares.length === 2) {
        const finalPercent = clampWorkspaceSplitPercent(nextShares[0] ?? 0)
        setWorkspaceSplitPercent(finalPercent)
        persistWorkspaceLayout(nextShares, finalPercent)
      } else {
        persistWorkspaceLayout(nextShares)
      }
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', finish)
      window.removeEventListener('touchcancel', cancel)
    }

    const cancel = () => {
      window.removeEventListener('touchmove', handleTouchMove)
      window.removeEventListener('touchend', finish)
      window.removeEventListener('touchcancel', cancel)
    }

    window.addEventListener('touchmove', handleTouchMove, { passive: false })
    window.addEventListener('touchend', finish, { passive: false })
    window.addEventListener('touchcancel', cancel)
  }

  return { beginWorkspaceSplitResize, beginWorkspaceSplitMouseResize, beginWorkspaceSplitTouchResize }
}
