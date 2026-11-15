import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Camera, Pin, ScanText, Trash2 } from 'lucide-react'
import { useCaptureFlow } from './useCaptureFlow'
import type { ObjectHeaderExtraAction } from './phoneActionBarModel'
import { captureIntoExistingSource } from '../app/captureFlow'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { indexAfterReorder, movedPageIds } from '../app/sourcePagesModel'
import { sourcePagesOf } from '../domain/sourcePages'
import type { SourceRecord } from '../domain/types'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { platformMethod } from '../platform/platformApi'
import { rerunPageOcr } from '../services/pageOcrRerun'
import { windowSourcePageStore } from '../services/sourcePageWindowPort'

type PageActions = {
  /** The pages (empty unless the source is an image source). */
  pages: ReturnType<typeof sourcePagesOf>
  index: number
  setIndex: (index: number) => void
  reorder: (pageIds: string[], movedPageId: string) => void
  chooseRun: (pageId: string, runIndex: number) => void
  /** Header actions (UI-3): Add Pages, Move Page Up/Down, Delete Page, Re-run Text Recognition, Keep as Source. */
  extraActions: ObjectHeaderExtraAction[]
  /** The iOS review sheet of the camera flow; render it once in the panel. */
  sheet: ReactNode
}

/**
 * An image source panel's page actions: every one goes through the page store (one write-queue job per
 * operation, STORE-9) and shows its failure through the notify owner. `keepAsSource` is the panel's
 * save of the record without its `chatId` (D1).
 */
export function useSourcePageActions(record: SourceRecord, vaultPath: string, enabled: boolean, keepAsSource: () => void): PageActions {
  const store = useMemo(() => windowSourcePageStore(vaultPath), [vaultPath])
  const camera = useCaptureFlow()
  const pages = record.mediaType === 'image' ? sourcePagesOf(record) : []
  const [chosen, setChosen] = useState<{ id: string; index: number }>({ id: record.id, index: 0 })
  const index = Math.min(chosen.id === record.id ? chosen.index : 0, Math.max(0, pages.length - 1))
  const setIndex = (next: number) => setChosen({ id: record.id, index: next })
  const current = pages[index]

  function run(job: () => Promise<unknown>) {
    void job().catch((error: unknown) => { reportUiPromiseFailure(error) })
  }
  const reorder = (pageIds: string[], movedPageId: string) => run(async () => {
    await store.reorderPages(record.id, pageIds)
    setIndex(indexAfterReorder(pageIds, movedPageId, index))
  })
  const move = (delta: -1 | 1) => {
    const ids = current ? movedPageIds(pages, current.id, delta) : null
    if (ids && current) reorder(ids, current.id)
  }

  const extraActions: ObjectHeaderExtraAction[] = []
  if (record.mediaType === 'image' && pages.length > 0) {
    if (camera.available) {
      extraActions.push({
        id: 'source-add-pages',
        label: 'Add Pages',
        icon: <Camera size={16} />,
        systemImage: 'camera',
        disabled: !enabled,
        onClick: () => run(async () => {
          const saved = await captureIntoExistingSource(camera.ports, store, record.id, { mode: 'photo' })
          if (saved) setIndex(sourcePagesOf(saved).length - 1)
        }),
      })
    }
    extraActions.push(
      { id: 'source-move-page-up', label: 'Move Page Up', icon: <ArrowUp size={16} />, systemImage: 'arrow.up', disabled: !enabled || index === 0, onClick: () => move(-1) },
      { id: 'source-move-page-down', label: 'Move Page Down', icon: <ArrowDown size={16} />, systemImage: 'arrow.down', disabled: !enabled || index >= pages.length - 1, onClick: () => move(1) },
      {
        id: 'source-delete-page',
        label: 'Delete Page',
        icon: <Trash2 size={16} />,
        systemImage: 'trash',
        disabled: !enabled || pages.length < 2,
        onClick: () => run(async () => {
          if (!current || !(await confirmDestructiveAction({ title: 'Delete Page', message: `Delete page ${index + 1} of ${pages.length}? The page image and its text are removed from this source.`, confirmTitle: 'Delete Page' }))) return
          await store.deletePage(record.id, current.id)
          setIndex(Math.max(0, index - 1))
        }),
      },
      {
        id: 'source-rerun-ocr',
        label: 'Re-run Text Recognition',
        icon: <ScanText size={16} />,
        systemImage: 'text.viewfinder',
        disabled: !enabled || !current,
        onClick: () => current && run(() => rerunPageOcr(vaultPath, record.id, current.id, 'apple-vision')),
      },
    )
    // Only a Mac, where main runs Ollama, offers the second reading by hand.
    if (platformMethod('rerunPageOcr')) {
      extraActions.push({
        id: 'source-rerun-ocr-ollama',
        label: 'Re-run Text Recognition with Ollama',
        icon: <ScanText size={16} />,
        systemImage: 'text.viewfinder',
        disabled: !enabled || !current,
        onClick: () => current && run(() => rerunPageOcr(vaultPath, record.id, current.id, 'ollama')),
      })
    }
  }
  if (record.chatId) {
    extraActions.push({ id: 'source-keep', label: 'Keep as Source', icon: <Pin size={16} />, systemImage: 'tray.and.arrow.down', disabled: !enabled, onClick: keepAsSource })
  }

  return {
    pages,
    index,
    setIndex,
    reorder,
    chooseRun: (pageId, runIndex) => run(() => store.chooseRun(record.id, pageId, runIndex)),
    extraActions,
    sheet: camera.sheet,
  }
}
