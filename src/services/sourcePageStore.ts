import { createShortId } from '../domain/ids'
import type { CapturedPage, OcrRun, OcrRunsFile, RecognizedPage } from '../domain/ocrTypes'
import { vaultPathForObject } from '../domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import { createBlankSourceRecord } from '../domain/sourceCreation'
import {
  choosePageRun,
  failSourcePage,
  waitSourcePage,
  newSourcePageId,
  ocrRunOf,
  ocrRunText,
  parseOcrRuns,
  pendingSourcePage,
  placePageTexts,
  removeSourcePage,
  reorderSourcePages,
  reviewSourcePage,
  serializeOcrRuns,
  sourcePagePaths,
  sourcePagesOf,
  withSourcePages,
} from '../domain/sourcePages'
import type { SourcePage, SourceRecord } from '../domain/types'
import { unknownErrorMessage } from '../domain/unknownText'

/**
 * The one owner of an image source's pages and their files (docs/camera-capture-ocr-design.md,
 * "Data model"). Every operation is one job of the vault's write queue (STORE-9) that reads the
 * source file first and decides from it (READ-3). Recognizers run before the job, so a slow OCR
 * never holds the queue; their text is in the save that creates the page (D6).
 */

/** The file operations inside one write-queue job; paths are vault-relative. */
export type SourcePageJob = {
  readText: (path: string) => Promise<string | null>
  /** `expected`: the text this job read (compare-before-write), null for create-if-absent, omitted for an unconditional write. */
  writeText: (path: string, text: string, expected?: string | null) => Promise<void>
  writeBytes: (path: string, bytes: Uint8Array) => Promise<void>
  /** Deletes the file; an absent file is not an error. */
  deleteFile: (path: string) => Promise<void>
}

export type SourcePageStorePort = {
  /** Runs `job` as one job of the vault's write queue. */
  run: <T>(job: (io: SourcePageJob) => Promise<T>) => Promise<T>
  /** UTC ISO with milliseconds (STORE-10). */
  now: () => string
  /** This device's recognizer (Apple Vision), the default of every create and append (D6); absent: pages are saved pending. */
  recognize?: RecognizePage
}

const unavailableMarker = '[recognizer-unavailable] '

/**
 * An error saying a recognizer could not run at all (no helper installed, it crashed, it did not answer): the
 * page stays pending with this reason and a later sweep retries. Any other error means the
 * recognizer ran and threw on the image, which fails the page.
 */
export function recognizerUnavailableError(reason: string): Error {
  // The marker survives an Electron IPC hop, which keeps the message but not the class.
  return new Error(`${unavailableMarker}${reason}`)
}

/** Why the recognizer could not run when `error` says so (its marker, which survives IPC); otherwise null. */
export function recognizerUnavailableReason(error: unknown): string | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const at = message.indexOf(unavailableMarker)
  return at < 0 ? null : message.slice(at + unavailableMarker.length).trim()
}

export type RecognizePage = (bytes: Uint8Array) => Promise<RecognizedPage>

type ImageSourceLinks = { chatId?: string; projectId?: string; taskId?: string; people?: readonly string[] }

type CreateImageSourceInput = {
  pages: readonly CapturedPage[]
  /** The id captureSource planned (a content id dedupes a re-import); omitted: a fresh id. */
  id?: string
  /** The sha256 of the imported file as it came in, before it was normalized. */
  contentHash?: string
  name?: string
  /** The imported file's name, when the pages came from one. */
  originalFileName?: string
  links?: ImageSourceLinks
  /** Replaces the port's recognizer for this save (tests). */
  recognize?: RecognizePage
}

type AddRunOptions = {
  /** Make the run's text the page's text. Default: only when the page has no chosen text yet (pending or failed). */
  choose?: boolean
  /** Mark the page for review (D8) with this sentence; the chosen text stays unless `choose`. */
  review?: string
}

/** What one page update does, decided from the page and its runs as read inside the write job (READ-3). */
export type PageUpdate = {
  /** A run appended to the page's runs file. */
  append?: OcrRun
  /** The index, in the runs after `append`, of the run whose text the page shows. */
  choose?: number
  /** Marks the page for review (D8) with this sentence, after `choose`. */
  review?: string
  /** Marks the page failed with this sentence. */
  fail?: string
  /** Leaves the page pending with this sentence: its recognizer could not run, a later pass retries. */
  wait?: string
}

/** Decides a page update from the page and its stored runs; null leaves the page as it is. */
type DecidePageUpdate = (page: SourcePage, runs: readonly OcrRun[]) => PageUpdate | null

export type SourcePageStore = {
  createImageSource: (input: CreateImageSourceInput) => Promise<SourceRecord>
  appendPages: (sourceId: string, pages: readonly CapturedPage[], recognize?: RecognizePage) => Promise<SourceRecord>
  deletePage: (sourceId: string, pageId: string) => Promise<SourceRecord>
  reorderPages: (sourceId: string, pageIds: readonly string[]) => Promise<SourceRecord>
  chooseRun: (sourceId: string, pageId: string, runIndex: number) => Promise<SourceRecord>
  addRun: (sourceId: string, pageId: string, run: OcrRun, options?: AddRunOptions) => Promise<SourceRecord>
  /**
   * One page update decided inside the job from the files it reads, for background writers (the
   * Mac extraction queue, a re-run): null when the source or the page is gone, or `decide` says so.
   */
  updatePage: (sourceId: string, pageId: string, decide: DecidePageUpdate) => Promise<SourceRecord | null>
}

/** A captured page, its new id, and what its recognizer gave (or why it failed). */
type PreparedPage = { page: SourcePage; bytes: Uint8Array; run?: OcrRun }

type LoadedSource = { record: SourceRecord; text: string }

const objectPath = (sourceId: string) => vaultPathForObject('source', sourceId)

export function createSourcePageStore(port: SourcePageStorePort): SourcePageStore {
  async function prepare(pages: readonly CapturedPage[], recognize: RecognizePage | undefined): Promise<PreparedPage[]> {
    const prepared: PreparedPage[] = []
    for (const captured of pages) {
      const pending = pendingSourcePage(newSourcePageId(), captured)
      if (!recognize) {
        prepared.push({ page: pending, bytes: captured.bytes })
        continue
      }
      try {
        const run = ocrRunOf(await recognize(captured.bytes), port.now())
        prepared.push({ page: choosePageRun(pending, run, run.at), bytes: captured.bytes, run })
      } catch (error) {
        const unavailable = recognizerUnavailableReason(error)
        if (unavailable !== null) {
          prepared.push({ page: waitSourcePage(pending, unavailable), bytes: captured.bytes })
          continue
        }
        // A recognizer failure never blocks the save: the page keeps its image and says why (D6).
        prepared.push({ page: failSourcePage(pending, unknownErrorMessage(error), port.now()), bytes: captured.bytes })
      }
    }
    return prepared
  }

  async function writePreparedFiles(io: SourcePageJob, sourceId: string, prepared: readonly PreparedPage[]) {
    for (const { page, bytes, run } of prepared) {
      const paths = sourcePagePaths(sourceId, page.id)
      await io.writeBytes(paths.image, bytes)
      if (run) {
        await io.writeText(paths.runs, serializeOcrRuns({ runs: [run] }), null)
        await io.writeText(paths.text, `${ocrRunText(run)}\n`, null)
      }
    }
  }

  async function load(io: SourcePageJob, sourceId: string): Promise<LoadedSource> {
    const text = await io.readText(objectPath(sourceId))
    if (text === null) throw new Error('That source is no longer in the vault.')
    const record = parseWorkspaceObjectForKind(text, 'source') as SourceRecord
    if (record.mediaType !== 'image') throw new Error('That source is not an image source.')
    return { record, text }
  }

  function pageOf(record: SourceRecord, pageId: string): SourcePage {
    const page = sourcePagesOf(record).find((entry) => entry.id === pageId)
    if (!page) throw new Error('That page is no longer in the source.')
    return page
  }

  async function readRuns(io: SourcePageJob, sourceId: string, pageId: string): Promise<OcrRunsFile> {
    const text = await io.readText(sourcePagePaths(sourceId, pageId).runs)
    return text === null ? { runs: [] } : parseOcrRuns(text)
  }

  /** The source with `pages`, its text rebuilt from every page's chosen text (`known` holds texts this job wrote). */
  async function saveWithPages(io: SourcePageJob, loaded: LoadedSource | null, base: SourceRecord, pages: readonly SourcePage[], known: ReadonlyMap<string, string>) {
    const texts: string[] = []
    for (const page of pages) {
      const written = known.get(page.id)
      texts.push(written ?? (await io.readText(sourcePagePaths(base.id, page.id).text)) ?? '')
    }
    const now = port.now()
    const placed = placePageTexts({ ...withSourcePages(base, pages), updatedAt: now }, texts, now)
    if (placed.sidecar) await io.writeText(placed.sidecar.relativePath, placed.sidecar.text)
    const serialized = serializeWorkspaceObject('source', placed.record, { preserveUnknownFrom: loaded ? loaded.text : null })
    await io.writeText(objectPath(base.id), serialized, loaded ? loaded.text : null)
    return placed.record
  }

  /** Appends, chooses, marks review or failure on one page, and saves the source when the page changed. */
  async function applyPageUpdate(io: SourcePageJob, loaded: LoadedSource, page: SourcePage, update: PageUpdate): Promise<SourceRecord> {
    const paths = sourcePagePaths(loaded.record.id, page.id)
    const runsText = await io.readText(paths.runs)
    let runs = runsText === null ? [] : parseOcrRuns(runsText).runs
    if (update.append) {
      runs = [...runs, update.append]
      await io.writeText(paths.runs, serializeOcrRuns({ runs }), runsText)
    }
    const known = new Map<string, string>()
    let next = page
    if (update.choose !== undefined) {
      const run = runs[update.choose]
      if (!run) throw new Error('That reading of the page is not stored.')
      const text = ocrRunText(run)
      await io.writeText(paths.text, `${text}\n`, await io.readText(paths.text))
      known.set(page.id, text)
      next = choosePageRun(next, run, port.now())
    }
    if (update.review !== undefined) next = reviewSourcePage(next, update.review, port.now())
    if (update.fail !== undefined) next = failSourcePage(next, update.fail, port.now())
    if (update.wait !== undefined) next = waitSourcePage(next, update.wait)
    if (next === page) return loaded.record
    const pages = sourcePagesOf(loaded.record).map((entry) => (entry.id === page.id ? next : entry))
    return saveWithPages(io, loaded, loaded.record, pages, known)
  }

  const knownTexts = (prepared: readonly PreparedPage[]) =>
    new Map(prepared.flatMap(({ page, run }) => (run ? [[page.id, ocrRunText(run)] as const] : [])))

  return {
    async createImageSource(input) {
      if (input.pages.length === 0) throw new Error('An image source needs at least one page.')
      const prepared = await prepare(input.pages, input.recognize ?? port.recognize)
      const now = port.now()
      const links = input.links ?? {}
      const people = [...new Set((links.people ?? []).map((person) => person.trim()).filter(Boolean))]
      const record: SourceRecord = {
        ...createBlankSourceRecord({ id: input.id ?? createShortId('source'), now }),
        ...(input.contentHash ? { contentHash: input.contentHash } : {}),
        name: input.name?.trim() || (input.pages.length > 1 ? 'Scan' : 'Photo'),
        mediaType: 'image',
        mimeType: 'image/jpeg',
        byteSize: input.pages.reduce((sum, page) => sum + page.bytes.byteLength, 0),
        ...(input.originalFileName ? { originalFileName: input.originalFileName } : {}),
        ...(links.projectId?.trim() ? { projectId: links.projectId.trim() } : {}),
        ...(links.taskId?.trim() ? { taskId: links.taskId.trim() } : {}),
        ...(links.chatId?.trim() ? { chatId: links.chatId.trim() } : {}),
        people,
      }
      return port.run(async (io) => {
        await writePreparedFiles(io, record.id, prepared)
        return saveWithPages(io, null, record, prepared.map((entry) => entry.page), knownTexts(prepared))
      })
    },

    async appendPages(sourceId, pages, recognize) {
      const prepared = await prepare(pages, recognize ?? port.recognize)
      return port.run(async (io) => {
        const loaded = await load(io, sourceId)
        await writePreparedFiles(io, sourceId, prepared)
        const added = prepared.map((entry) => entry.page)
        const byteSize = (loaded.record.byteSize ?? 0) + prepared.reduce((sum, entry) => sum + entry.bytes.byteLength, 0)
        return saveWithPages(io, loaded, { ...loaded.record, byteSize }, [...sourcePagesOf(loaded.record), ...added], knownTexts(prepared))
      })
    },

    async deletePage(sourceId, pageId) {
      return port.run(async (io) => {
        const loaded = await load(io, sourceId)
        pageOf(loaded.record, pageId)
        const pages = removeSourcePage(sourcePagesOf(loaded.record), pageId)
        if (pages.length === 0) throw new Error('An image source keeps at least one page; delete the source instead.')
        const saved = await saveWithPages(io, loaded, loaded.record, pages, new Map())
        // The object no longer names the page, so its files go after it is saved.
        const paths = sourcePagePaths(sourceId, pageId)
        for (const path of [paths.image, paths.text, paths.runs]) await io.deleteFile(path)
        return saved
      })
    },

    async reorderPages(sourceId, pageIds) {
      return port.run(async (io) => {
        const loaded = await load(io, sourceId)
        return saveWithPages(io, loaded, loaded.record, reorderSourcePages(sourcePagesOf(loaded.record), pageIds), new Map())
      })
    },

    async chooseRun(sourceId, pageId, runIndex) {
      return port.run(async (io) => {
        const loaded = await load(io, sourceId)
        return applyPageUpdate(io, loaded, pageOf(loaded.record, pageId), { choose: runIndex })
      })
    },

    async addRun(sourceId, pageId, run, options = {}) {
      return port.run(async (io) => {
        const loaded = await load(io, sourceId)
        const page = pageOf(loaded.record, pageId)
        const runs = await readRuns(io, sourceId, pageId)
        const choose = options.choose ?? (page.ocrStatus === 'pending' || page.ocrStatus === 'failed')
        return applyPageUpdate(io, loaded, page, {
          append: run,
          ...(choose ? { choose: runs.runs.length } : {}),
          ...(options.review !== undefined ? { review: options.review } : {}),
        })
      })
    },

    async updatePage(sourceId, pageId, decide) {
      return port.run(async (io) => {
        const text = await io.readText(objectPath(sourceId))
        if (text === null) return null
        const loaded = await load(io, sourceId)
        const page = sourcePagesOf(loaded.record).find((entry) => entry.id === pageId)
        if (!page) return null
        const update = decide(page, (await readRuns(io, sourceId, pageId)).runs)
        return update ? applyPageUpdate(io, loaded, page, update) : null
      })
    },
  }
}
