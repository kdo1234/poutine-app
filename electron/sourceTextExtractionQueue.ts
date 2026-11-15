import { nowIso } from '../src/domain/dateKeys'
import { objectAssetParentDir } from '../src/domain/objectAssetPaths'
import { vaultPathForObject } from '../src/domain/objectSchemas'
import { isConfiguredObjectId, objectIdFromPath } from '../src/domain/objectStorage'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../src/domain/objectYaml'
import { pagesAwaitingReading, sourceAwaitsTextExtraction } from '../src/domain/sourceAwaitsTextExtraction'
import { extractSourceText } from '../src/domain/sourceTextExtraction'
import { placeExtractedText } from '../src/domain/sourceTextPlacement'
import type { SourceRecord } from '../src/domain/types'
import { slashPath } from '../src/domain/vaultPathIdentity'
import { readSourcePages, type PageOcrEngines } from '../src/services/pageOcr'
import type { SourcePageStore } from '../src/services/sourcePageStore'

/** Writes inside one vault write-queue job. */
export type SourceTextWrite = {
  writeText(path: string, content: string): Promise<void>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
}

export type SourceTextExtractionQueueDeps = {
  readText(root: string, relativePath: string): Promise<string | null>
  readBytes(root: string, relativePath: string): Promise<Uint8Array | null>
  /** One job of the vault's write queue. Nothing else writes the vault until it finishes. */
  run<T>(root: string, job: (writes: SourceTextWrite) => Promise<T>): Promise<T>
  /** Source ids, or null when the index cannot answer. An empty list means there are none. */
  listSourceIds(root: string): Promise<readonly string[] | null>
  log(event: string, error: unknown): void
  /** Defaults to the repo clock (`nowIso`). */
  now?: () => string
  /** Defaults to `extractSourceText`. Tests pass a stand-in. */
  extract?: typeof extractSourceText
  /**
   * Image sources (docs/camera-capture-ocr-design.md D6-D8): the vault's page store (one write-queue
   * job per page write) and the engines that read pages on this Mac now. Absent: they are left alone.
   */
  pageReading?: {
    store(root: string): SourcePageStore
    engines(): Promise<PageOcrEngines>
  }
}

type ReadSource = { text: string; record: SourceRecord }

const attemptsPerRun = 2

/**
 * In-process extraction for sources on a Mac. `noteSource` and `sweep` return before any
 * extract runs. The only write is the finished text, or a failure reason, on the source.
 * A file that is not here yet is left untouched so a later arrival can try. No claim.
 * An image source's pages are read through the page store instead (src/services/pageOcr.ts).
 */
export function createSourceTextExtractionQueue(deps: SourceTextExtractionQueueDeps) {
  const now = deps.now ?? nowIso
  const extract = deps.extract ?? extractSourceText
  const pending: { root: string; sourceId: string }[] = []
  const queued = new Set<string>()
  const active = new Set<string>()
  const repeat = new Set<string>()
  let draining = false
  let drainPromise: Promise<void> | null = null
  let sweeps = 0
  let sweepTail: Promise<void> = Promise.resolve()

  function keyOf(root: string, sourceId: string) {
    return `${root}\0${sourceId}`
  }

  function noteSource(root: string, sourceId: string): void {
    const key = keyOf(root, sourceId)
    if (active.has(key)) {
      repeat.add(key)
      return
    }
    if (queued.has(key)) return
    queued.add(key)
    pending.push({ root, sourceId })
    schedule()
  }

  function notePath(root: string, relativePath: string): void {
    const sourceId = sourceIdFromVaultRelativePath(relativePath)
    if (sourceId) noteSource(root, sourceId)
  }

  function notePaths(root: string, relativePaths: readonly string[]): void {
    for (const relativePath of relativePaths) notePath(root, relativePath)
  }

  /** Sources already in the vault whose text was never written (a quit mid-extract, or a file that arrived while this Mac was closed). */
  function sweep(root: string): void {
    sweeps += 1
    sweepTail = runSweep(sweepTail, root)
  }

  async function runSweep(previous: Promise<void>, vaultRoot: string): Promise<void> {
    try {
      await previous
      await sweepRoot(vaultRoot)
    } catch (error) {
      deps.log('source_text.list_failed', error)
    } finally {
      sweeps -= 1
    }
  }

  async function sweepRoot(root: string) {
    let ids: readonly string[] | null
    try {
      ids = await deps.listSourceIds(root)
    } catch (error) {
      deps.log('source_text.list_failed', error)
      return
    }
    if (!ids) return
    for (const sourceId of ids) noteSource(root, sourceId)
  }

  function schedule() {
    if (draining) return
    draining = true
    drainPromise = pump().finally(() => {
      draining = false
      if (pending.length > 0) {
        drainPromise = null
        schedule()
        return
      }
      drainPromise = null
    })
  }

  async function pump() {
    while (pending.length > 0) {
      const job = pending.shift()
      if (!job) break
      const key = keyOf(job.root, job.sourceId)
      queued.delete(key)
      active.add(key)
      try {
        await extractOne(job.root, job.sourceId)
      } catch (error) {
        deps.log('source_text.extract_failed', error)
      } finally {
        active.delete(key)
        if (repeat.delete(key)) noteSource(job.root, job.sourceId)
      }
    }
  }

  async function idle(): Promise<void> {
    while (sweeps > 0 || draining || pending.length > 0 || drainPromise) {
      const drain = drainPromise
      const sweepPromise = sweepTail
      if (drain) await drain
      await sweepPromise
      await Promise.resolve()
    }
  }

  async function extractOne(root: string, sourceId: string) {
    let objectPath: string
    try {
      objectPath = vaultPathForObject('source', sourceId)
    } catch (error) {
      deps.log('source_text.read_failed', error)
      return
    }
    const head = await readRecord(root, objectPath)
    if (head?.record.mediaType === 'image') {
      await readImagePages(root, head.record)
      return
    }
    for (let attempt = 0; attempt < attemptsPerRun; attempt += 1) {
      const loaded = await readWaiting(root, objectPath)
      if (!loaded) return
      const extraction = await extract({
        mediaType: loaded.record.mediaType,
        fileName: fileNameOf(loaded.record),
        bytes: loaded.bytes,
        now: now(),
      })
      const outcome = await deps.run(root, (writes) => commitExtraction(root, objectPath, loaded.assetPath, loaded.bytes, extraction, writes))
      if (outcome !== 'retry') return
    }
  }

  async function readImagePages(root: string, record: SourceRecord) {
    const reading = deps.pageReading
    if (!reading || pagesAwaitingReading(record, true).length === 0) return
    await readSourcePages({
      store: reading.store(root),
      readBytes: (path) => readBytesOrNull(root, path),
      readText: (path) => deps.readText(root, path),
      engines: await reading.engines(),
      now,
      log: deps.log,
    }, record)
  }

  async function commitExtraction(
    root: string,
    objectPath: string,
    assetPath: string,
    bytes: Uint8Array,
    extraction: Awaited<ReturnType<typeof extractSourceText>>,
    writes: SourceTextWrite,
  ): Promise<'done' | 'retry'> {
    const latest = await readRecord(root, objectPath)
    if (!latest || !sourceAwaitsTextExtraction(latest.record)) return 'done'
    const latestAsset = latest.record.assetPath
    if (!latestAsset) return 'done'
    const latestBytes = await readBytesOrNull(root, latestAsset)
    if (!latestBytes) return 'done'
    if (latestAsset !== assetPath || !sameBytes(latestBytes, bytes)) return 'retry'
    const placed = placeExtractedText(latest.record, extraction)
    let text: string
    try {
      text = serializeWorkspaceObject('source', placed.record, { preserveUnknownFrom: latest.text })
    } catch (error) {
      deps.log('source_text.write_failed', error)
      return 'done'
    }
    if (placed.sidecar) await writes.writeBytes(placed.sidecar.relativePath, new TextEncoder().encode(placed.sidecar.text))
    await writes.writeText(objectPath, text)
    return 'done'
  }

  async function readWaiting(root: string, objectPath: string) {
    const read = await readRecord(root, objectPath)
    if (!read || !sourceAwaitsTextExtraction(read.record)) return null
    const assetPath = read.record.assetPath
    if (!assetPath) return null
    const bytes = await readBytesOrNull(root, assetPath)
    if (!bytes) return null
    return { assetPath, bytes, record: read.record }
  }

  async function readRecord(root: string, objectPath: string): Promise<ReadSource | null> {
    let text: string | null
    try {
      text = await deps.readText(root, objectPath)
    } catch (error) {
      deps.log('source_text.read_failed', error)
      return null
    }
    if (text === null) return null
    try {
      return { text, record: parseWorkspaceObjectForKind(text, 'source') as SourceRecord }
    } catch (error) {
      deps.log('source_text.read_failed', error)
      return null
    }
  }

  async function readBytesOrNull(root: string, assetPath: string): Promise<Uint8Array | null> {
    try {
      return await deps.readBytes(root, assetPath)
    } catch (error) {
      deps.log('source_text.read_failed', error)
      return null
    }
  }

  return { noteSource, notePath, notePaths, sweep, idle }
}

/** The source id a vault-relative object or asset path names, or null when it is not one. */
export function sourceIdFromVaultRelativePath(relativePath: string): string | null {
  const normalized = slashPath(relativePath).replace(/^\/+/u, '')
  const object = objectIdFromPath(normalized)
  if (object?.kind === 'source') return object.id
  const parent = objectAssetParentDir('source')
  if (!parent) return null
  const prefix = `${parent}/`
  if (!normalized.startsWith(prefix)) return null
  const slash = normalized.indexOf('/', prefix.length)
  if (slash < 0) return null
  const id = normalized.slice(prefix.length, slash)
  return isConfiguredObjectId(id, 'source') ? id : null
}

function fileNameOf(source: SourceRecord): string {
  if (source.originalFileName) return source.originalFileName
  const base = source.assetPath?.split('/').filter(Boolean).at(-1)
  return base || 'file'
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false
  return true
}
