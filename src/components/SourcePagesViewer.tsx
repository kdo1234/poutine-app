import { useEffect, useState, type DragEvent, type KeyboardEvent } from 'react'
import { FilePreview } from './FilePreview'
import { EmptyState } from './FormAtoms'
import { TextButton } from './TextButton'
import { droppedPageIds, movedPageIds, pageCounterLabel, pageRunChoices, pageStatusText } from '../app/sourcePagesModel'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { parseOcrRuns, sourcePagePaths } from '../domain/sourcePages'
import type { FilePreviewTarget } from '../domain/filePreview'
import type { OcrRun } from '../domain/ocrTypes'
import type { SourcePage } from '../domain/types'
import { isMissingFileError } from '../domain/errorText/errorCore'
import { joinVaultPath } from '../domain/vaultPathIdentity'
import { platformApi } from '../platform/platformApi'
import '../styles/source-pages.css'

function pageTarget(sourceId: string, page: SourcePage, index: number, title: string): FilePreviewTarget {
  const fileName = `Page ${index + 1}.jpg`
  return { relativePath: sourcePagePaths(sourceId, page.id).image, mimeType: 'image/jpeg', fileName, title: title || fileName, kind: 'image' }
}

/** A page file's text; a file not there yet (a page still being read) is no text. */
async function readIfPresent(read: (path: string) => Promise<string>, path: string): Promise<string> {
  try {
    return await read(path)
  } catch (error: unknown) {
    if (isMissingFileError(error)) return ''
    throw error
  }
}

/** A page's chosen text and every engine run, read from its files; refreshed when the page's OCR state changes. */
function usePageFiles(vaultPath: string, sourceId: string, page: SourcePage | undefined): { text: string; runs: OcrRun[] } {
  const key = page ? `${vaultPath}\u0000${sourceId}\u0000${page.id}\u0000${page.ocrStatus}\u0000${page.ocrEngine ?? ''}\u0000${page.ocrAt ?? ''}` : ''
  const [loaded, setLoaded] = useState<{ key: string; text: string; runs: OcrRun[] } | null>(null)
  useEffect(() => {
    const api = platformApi()
    if (!page || !api || !vaultPath) return
    let cancelled = false
    const paths = sourcePagePaths(sourceId, page.id)
    void (async () => {
      try {
        const text = await readIfPresent(api.readFile, joinVaultPath(vaultPath, paths.text))
        const runsText = await readIfPresent(api.readFile, joinVaultPath(vaultPath, paths.runs))
        const runs = runsText.trim() ? parseOcrRuns(runsText).runs : []
        if (!cancelled) setLoaded({ key, text, runs })
      } catch (error: unknown) {
        if (!cancelled) reportUiPromiseFailure(error)
      }
    })()
    return () => { cancelled = true }
  }, [key, page, sourceId, vaultPath])
  return loaded?.key === key ? loaded : { text: '', runs: [] }
}

/**
 * The pages of an image source (D2, D8, D11): the current page large, a thumbnail strip (drag to
 * reorder; Alt+Arrow moves the focused page), "Page N of M", and under the page its text with the
 * engine that read it. A page the engines disagree on shows the review notice and a Vision / Ollama
 * toggle. The page actions themselves (add, delete, move, keep) are the panel's header actions.
 */
export function SourcePagesViewer({ sourceId, title, pages, vaultPath, index, disabled, onSelect, onReorder, onChooseRun }: {
  sourceId: string
  /** The source's name: the accessible name of the page image. */
  title: string
  pages: readonly SourcePage[]
  vaultPath: string
  index: number
  disabled: boolean
  onSelect: (index: number) => void
  onReorder: (pageIds: string[], movedPageId: string) => void
  onChooseRun: (pageId: string, runIndex: number) => void
}) {
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const current = pages[index]
  const files = usePageFiles(vaultPath, sourceId, current)
  if (!current) return <EmptyState>This source has no pages.</EmptyState>
  const status = pageStatusText(current)
  const choices = pageRunChoices(files.runs, current.ocrEngine)

  function onThumbKey(event: KeyboardEvent<HTMLButtonElement>, page: SourcePage, at: number) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? -1 : 1
    if (event.altKey) {
      const ids = disabled ? null : movedPageIds(pages, page.id, delta)
      if (ids) onReorder(ids, page.id)
    } else if (pages[at + delta]) {
      onSelect(at + delta)
    }
  }

  function onDrop(event: DragEvent<HTMLButtonElement>, toId: string) {
    event.preventDefault()
    const ids = dragId && !disabled ? droppedPageIds(pages, dragId, toId) : null
    if (ids && dragId) onReorder(ids, dragId)
    setDragId(null)
    setOverId(null)
  }

  return (
    <div className="source-pages">
      <p className="source-pages-counter" role="status">{pageCounterLabel(index, pages.length)}</p>
      <div className="source-pages-current"><FilePreview vaultPath={vaultPath} target={pageTarget(sourceId, current, index, title)} /></div>
      {pages.length > 1 ? (
        <div className="source-pages-strip" role="group" aria-label="Pages">
          {pages.map((page, at) => (
            <button
              key={page.id}
              type="button"
              className={`button-base source-pages-thumb${overId === page.id ? ' is-drop-target' : ''}`}
              aria-label={pageCounterLabel(at, pages.length)}
              aria-current={at === index}
              draggable={!disabled}
              onClick={() => onSelect(at)}
              onKeyDown={(event) => onThumbKey(event, page, at)}
              onDragStart={() => setDragId(page.id)}
              onDragOver={(event) => { event.preventDefault(); setOverId(page.id) }}
              onDragEnd={() => { setDragId(null); setOverId(null) }}
              onDrop={(event) => onDrop(event, page.id)}
            >
              <FilePreview vaultPath={vaultPath} target={pageTarget(sourceId, page, at, `${title} ${at + 1}`)} />
            </button>
          ))}
        </div>
      ) : null}
      {status.notice ? <p className="source-pages-notice" role="status">{status.notice}</p> : null}
      {choices.length > 0 ? (
        <div className="source-pages-toggle" role="group" aria-label="Text from">
          {choices.map((choice) => (
            <TextButton key={choice.label} aria-pressed={choice.chosen} disabled={disabled} onClick={() => onChooseRun(current.id, choice.runIndex)}>{choice.label}</TextButton>
          ))}
        </div>
      ) : null}
      {files.text.trim() ? <pre className="document-readable-text">{files.text}</pre> : null}
      {status.engine ? <p className="source-pages-engine">Read by {status.engine}</p> : null}
    </div>
  )
}
