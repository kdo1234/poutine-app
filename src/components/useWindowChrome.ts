import { useEffect, useState } from 'react'
import { buildInfo } from '../app/buildInfo'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { nowDate } from '../domain/dateKeys'

export function useWindowChrome() {
  const [gitBranch, setGitBranch] = useState(() => buildInfo.gitBranch.trim())
  const [windowFullScreen, setWindowFullScreen] = useState(false)
  const [sidebarClockNow, setSidebarClockNow] = useState(() => nowDate())
  const [windowPinned, setWindowPinned] = useState(false)

  useEffect(() => {
    let disposed = false
    async function loadGitBranch() {
      const branch = await window.poutine?.readGitBranch?.()
      if (!disposed) setGitBranch(branch?.trim() || buildInfo.gitBranch.trim())
    }
    void loadGitBranch()
    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    let disposed = false
    async function loadPinnedWindowState() {
      const pinned = await window.poutine?.isAlwaysOnTop?.()
      if (!disposed) setWindowPinned(Boolean(pinned))
    }
    void loadPinnedWindowState()
    return () => {
      disposed = true
    }
  }, [])

  async function toggleWindowPinned() {
    if (!window.poutine?.setAlwaysOnTop) return
    const nextPinned = !windowPinned
    setWindowPinned(nextPinned)
    try {
      const result = await window.poutine.setAlwaysOnTop(nextPinned)
      setWindowPinned(result.pinned)
    } catch {
      setWindowPinned(!nextPinned)
    }
  }

  useEffect(() => {
    let disposed = false
    const pending = window.poutine?.isWindowFullScreen?.()
    if (pending !== undefined) void (async () => {
      try {
        const fullScreen = await pending
        if (!disposed) setWindowFullScreen(Boolean(fullScreen))
      } catch (error: unknown) {
        return reportUiPromiseFailure(error)
      }
    })()
    const unsubscribe = window.poutine?.onWindowFullScreenChanged?.((fullScreen) => {
      setWindowFullScreen(fullScreen)
    })
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [])

  useEffect(() => {
    if (!windowFullScreen) return undefined
    const interval = window.setInterval(() => setSidebarClockNow(nowDate()), 1000)
    return () => window.clearInterval(interval)
  }, [windowFullScreen])

  return { gitBranch, windowFullScreen, sidebarClockNow, windowPinned, toggleWindowPinned }
}
