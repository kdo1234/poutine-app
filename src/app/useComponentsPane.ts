/**
 * State behind Settings -> Components (ComponentsSettings): the rows from main,
 * the checkbox selection for "Install selected", the row an Install… link opened,
 * and every row action. Re-reads on `components:changed`; owned by the pane.
 */
import { useCallback, useEffect, useState } from 'react'
import { formatByteSize } from '../domain/onDeviceModels'
import { componentsActionMessage, type ComponentRow, type ComponentsActionResult, type ComponentsPaneStatus } from '../platform/componentPlatformTypes'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformApi, platformMethod } from '../platform/platformApi'
import { subscribeComponentRowRequests } from './componentRowLinks'
import { installableComponentIds } from './componentRowModel'
import { watchComponentStatus } from './componentStatusWatch'
import { reportUiPromiseFailure } from './appNoticeStore'

export type ComponentsPaneNotice = { text: string; error: boolean } | null

export function useComponentsPane() {
  const [status, setStatus] = useState<ComponentsPaneStatus | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [focusId, setFocusId] = useState<string | null>(null)
  const [notice, setNotice] = useState<ComponentsPaneNotice>(null)

  const refresh = useCallback(async () => {
    const next = await platformMethod('componentsPaneStatus')?.()
    if (next) setStatus(next)
    return next ?? null
  }, [])

  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.componentsPaneStatus) return undefined
    let disposed = false
    const stopWatching = watchComponentStatus(() => bridge.componentsPaneStatus?.(), setStatus, bridge.onComponentsChanged?.bind(bridge))
    // An Install… link: select its rows and bring the first into view.
    const unsubscribeLinks = subscribeComponentRowRequests((ids) => {
      void (async () => {
        try {
          const next = await refresh()
          if (disposed) return
          const installable = new Set(installableComponentIds(next))
          setSelected(new Set(ids.filter((id) => installable.has(id))))
          setFocusId(ids[0] ?? null)
        } catch (error: unknown) {
          return reportUiPromiseFailure(error)
        }
      })()
    })
    return () => {
      disposed = true
      stopWatching()
      unsubscribeLinks()
    }
  }, [refresh])

  const report = (result: ComponentsActionResult | undefined, done = '') => {
    if (!result) return
    setNotice(result.ok ? (done ? { text: done, error: false } : null) : { text: componentsActionMessage(result), error: true })
  }

  const toggle = (id: string, checked: boolean) => setSelected((current) => {
    const next = new Set(current)
    if (checked) next.add(id)
    else next.delete(id)
    return next
  })

  const install = async (ids: readonly string[]) => {
    setNotice(null)
    const result = await platformMethod('componentsInstall')?.([...ids])
    report(result)
    if (result?.ok) setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))))
  }

  const remove = async (row: ComponentRow) => {
    const confirmed = await confirmDestructiveAction({
      title: `Remove ${row.label}?`,
      message: `${row.diskBytes !== undefined ? `Frees ${formatByteSize(row.diskBytes)}. ` : ''}What needs it stops working until you install it again (a new download).`,
      confirmTitle: 'Remove',
      cancelTitle: 'Cancel',
    })
    if (confirmed) report(await platformMethod('componentsRemove')?.(row.id), `${row.label} removed.`)
  }

  return {
    status,
    available: 'componentsPaneStatus' in (platformApi() ?? {}),
    selected,
    focusId,
    notice,
    clearFocus: () => setFocusId(null),
    toggle,
    selectAll: (checked: boolean) => setSelected(checked ? new Set(installableComponentIds(status)) : new Set()),
    installSelected: () => install([...selected]),
    install: (id: string) => install([id]),
    cancel: (id: string) => void platformMethod('componentsCancel')?.(id),
    cancelAll: () => void platformMethod('componentsCancelAll')?.(),
    remove,
    verify: async (id: string) => report(await platformMethod('componentsVerify')?.(id)),
    showInFinder: async (id: string) => report(await platformMethod('componentsShowInFinder')?.(id)),
    checkAgain: () => void platformMethod('componentsCheckAgain')?.(),
  }
}
