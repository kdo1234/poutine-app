import { describe, expect, it } from 'vitest'
import { setClockForTests } from '../src/domain/dateKeys'
import { maxVaultObjectBytes } from '../src/domain/limits'
import { vaultPathForObject } from '../src/domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../src/domain/objectYaml'
import { extractSourceText } from '../src/domain/sourceTextExtraction'
import { extractedTextRelativePath } from '../src/domain/sourceTextPlacement'
import { sourceRecord } from '../src/test/recordFixtures'
import type { SourceRecord } from '../src/domain/types'
import { createSourceTextExtractionQueue, sourceIdFromVaultRelativePath, type SourceTextExtractionQueueDeps, type SourceTextWrite } from './sourceTextExtractionQueue'

const root = '/vault'
const sourceId = 'source_file_abc'
const objectPath = vaultPathForObject('source', sourceId)
const assetPath = `assets/${sourceId}/Note.txt`
const clock = '2026-11-07T18:04:05.006Z'

function sourceFile(patch: Partial<SourceRecord> = {}, extra = ''): string {
  const text = serializeWorkspaceObject('source', sourceRecord({
    id: sourceId,
    name: 'Note.txt',
    mediaType: 'text',
    originalFileName: 'Note.txt',
    assetPath,
    readableText: '',
    ...patch,
  }), { preserveUnknownFrom: null })
  return extra ? `${text}${extra}` : text
}

function memoryDeps(files: Map<string, string | Uint8Array>, patch: Partial<SourceTextExtractionQueueDeps> = {}): SourceTextExtractionQueueDeps & { writes: string[] } {
  const writes: string[] = []
  return {
    writes,
    async readText(_root, path) {
      const value = files.get(path)
      if (value === undefined) return null
      if (typeof value !== 'string') throw new Error(`${path} is not text`)
      return value
    },
    async readBytes(_root, path) {
      const value = files.get(path)
      if (value === undefined) return null
      return typeof value === 'string' ? new TextEncoder().encode(value) : value
    },
    async run(_root, job) {
      const writesApi: SourceTextWrite = {
        async writeText(path, content) {
          writes.push(path)
          files.set(path, content)
        },
        async writeBytes(path, bytes) {
          writes.push(path)
          files.set(path, bytes)
        },
      }
      return job(writesApi)
    },
    async listSourceIds() {
      return []
    },
    log(event, error) {
      throw new Error(`${event}: ${error instanceof Error ? error.message : String(error)}`)
    },
    ...patch,
  }
}

function readSource(files: Map<string, string | Uint8Array>): SourceRecord {
  const text = files.get(objectPath)
  if (typeof text !== 'string') throw new Error('source file missing')
  return parseWorkspaceObjectForKind(text, 'source') as SourceRecord
}

describe('sourceIdFromVaultRelativePath', () => {
  it('names a source from its object file or its asset folder', () => {
    expect(sourceIdFromVaultRelativePath('source/source_file_abc.toml')).toBe('source_file_abc')
    expect(sourceIdFromVaultRelativePath('assets/source_file_abc/Note.pdf')).toBe('source_file_abc')
    expect(sourceIdFromVaultRelativePath('assets/source_file_abc/extracted.txt')).toBe('source_file_abc')
    expect(sourceIdFromVaultRelativePath('\\assets\\source_file_abc\\Note.pdf')).toBe('source_file_abc')
  })

  it('ignores other files and a copy of a source', () => {
    expect(sourceIdFromVaultRelativePath('note/note_a.toml')).toBeNull()
    expect(sourceIdFromVaultRelativePath('assets/attachments/file.pdf')).toBeNull()
    expect(sourceIdFromVaultRelativePath('source/source_file_abc copy.toml')).toBeNull()
    expect(sourceIdFromVaultRelativePath('assets/source_file_abc')).toBeNull()
  })
})

describe('source text extraction queue', () => {
  it('returns before the extract finishes, then writes the text with the repo clock', async () => {
    setClockForTests(Date.parse(clock))
    try {
      const files = new Map<string, string | Uint8Array>([
        [objectPath, sourceFile()],
        [assetPath, 'plain line'],
      ])
      let release: () => void = () => {}
      const gate = new Promise<void>((resolve) => { release = resolve })
      let entered = false
      let markEntered: () => void = () => {}
      const seen = new Promise<void>((resolve) => { markEntered = resolve })
      const queue = createSourceTextExtractionQueue(memoryDeps(files, {
        async extract(input) {
          entered = true
          markEntered()
          await gate
          return extractSourceText(input)
        },
      }))
      queue.noteSource(root, sourceId)
      expect(entered).toBe(false)
      await seen
      expect(files.get(objectPath)).toBe(sourceFile())
      release()
      await queue.idle()
      const saved = readSource(files)
      expect(saved.readableText).toBe('plain line')
      expect(saved.extractionStatus).toBe('extracted')
      expect(saved.extractionExtractedAt).toBe(clock)
      expect(saved.extractionExtractor).toBe('utf-8')
      expect(saved.extractedTextPath).toBeUndefined()
    } finally {
      setClockForTests(null)
    }
  })

  it('does not retry a failed extract, a web clip, text already stored, or a missing file', async () => {
    const files = new Map<string, string | Uint8Array>([
      [objectPath, sourceFile({ extractionStatus: 'failed', extractionReason: 'This PDF looks damaged and couldn\'t be read.', readableText: '' })],
      [assetPath, 'plain line'],
    ])
    const queue = createSourceTextExtractionQueue(memoryDeps(files, {
      async extract() {
        throw new Error('retried')
      },
    }))
    queue.noteSource(root, sourceId)
    queue.notePath(root, objectPath)
    await queue.idle()
    expect(readSource(files).extractionStatus).toBe('failed')

    files.set(objectPath, sourceFile({ mediaType: 'web', readableText: 'clip text', assetPath: '' }))
    queue.noteSource(root, sourceId)
    await queue.idle()
    expect(readSource(files).readableText).toBe('clip text')

    files.set(objectPath, sourceFile({ readableText: 'kept by hand' }))
    queue.noteSource(root, sourceId)
    await queue.idle()
    expect(readSource(files).readableText).toBe('kept by hand')
    expect(readSource(files).extractionStatus).toBeUndefined()

    files.set(objectPath, sourceFile())
    files.delete(assetPath)
    queue.noteSource(root, sourceId)
    await queue.idle()
    expect(readSource(files).extractionStatus).toBeUndefined()

    files.set(objectPath, sourceFile())
    files.set(assetPath, 'plain line')
    const landed = createSourceTextExtractionQueue(memoryDeps(files, {
      async extract(input) {
        files.set(objectPath, sourceFile({ extractionStatus: 'failed', extractionReason: 'stopped', readableText: '' }))
        return extractSourceText(input)
      },
    }))
    landed.noteSource(root, sourceId)
    await landed.idle()
    expect(readSource(files).extractionStatus).toBe('failed')
    expect(readSource(files).extractionReason).toBe('stopped')
    expect(readSource(files).readableText).toBe('')
  })

  it('skips an image, and writes a partial extract beside the source', async () => {
    setClockForTests(Date.parse(clock))
    try {
      const imagePath = `assets/${sourceId}/Shot.png`
      const files = new Map<string, string | Uint8Array>([
        [objectPath, sourceFile({ mediaType: 'image', originalFileName: 'Shot.png', assetPath: imagePath })],
        [imagePath, new Uint8Array([1, 2, 3])],
      ])
      const before = files.get(objectPath)
      const queue = createSourceTextExtractionQueue(memoryDeps(files))
      queue.notePath(root, imagePath)
      await queue.idle()
      expect(files.get(objectPath)).toBe(before)

      const text = 'b'.repeat(maxVaultObjectBytes + 1000)
      files.set(objectPath, sourceFile())
      files.set(assetPath, 'short')
      const partial = createSourceTextExtractionQueue(memoryDeps(files, {
        async extract(input) {
          return { text, status: 'extracted', reason: '', extractor: 'utf-8', extractedAt: input.now }
        },
      }))
      partial.noteSource(root, sourceId)
      await partial.idle()
      const saved = readSource(files)
      expect(saved.extractionStatus).toBe('partial')
      expect(saved.extractedTextPath).toBe(extractedTextRelativePath(sourceId))
      expect(text.startsWith(saved.readableText ?? '')).toBe(true)
      const sidecar = files.get(extractedTextRelativePath(sourceId))
      expect(sidecar).toBeInstanceOf(Uint8Array)
      const bytes = sidecar as Uint8Array
      expect(bytes.byteLength).toBe(text.length)
      expect(bytes[0]).toBe('b'.charCodeAt(0))
      expect(bytes[bytes.byteLength - 1]).toBe('b'.charCodeAt(0))
    } finally {
      setClockForTests(null)
    }
  })

  it('keeps an unknown field and does not write over a source deleted while it was reading', async () => {
    const files = new Map<string, string | Uint8Array>([
      [objectPath, sourceFile({}, '\nkept = "yes"\n')],
      [assetPath, 'plain line'],
    ])
    const queue = createSourceTextExtractionQueue(memoryDeps(files))
    queue.noteSource(root, sourceId)
    await queue.idle()
    const text = files.get(objectPath)
    expect(typeof text).toBe('string')
    expect(text).toContain('kept = "yes"')
    expect(readSource(files).readableText).toBe('plain line')

    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    files.set(objectPath, sourceFile())
    const deleting = createSourceTextExtractionQueue(memoryDeps(files, {
      async extract(input) {
        files.delete(objectPath)
        await gate
        return extractSourceText(input)
      },
    }))
    deleting.noteSource(root, sourceId)
    await Promise.resolve()
    await Promise.resolve()
    release()
    await deleting.idle()
    expect(files.has(objectPath)).toBe(false)
  })

  it('extracts a source the index still lists with no text, and skips the list when the index cannot answer', async () => {
    const files = new Map<string, string | Uint8Array>([
      [objectPath, sourceFile()],
      [assetPath, 'from a phone'],
    ])
    const listed = createSourceTextExtractionQueue(memoryDeps(files, {
      async listSourceIds() {
        return [sourceId]
      },
    }))
    listed.sweep(root)
    await listed.idle()
    expect(readSource(files).readableText).toBe('from a phone')

    files.set(objectPath, sourceFile())
    let asked = false
    const unknown = createSourceTextExtractionQueue(memoryDeps(files, {
      async listSourceIds() {
        asked = true
        return null
      },
      async extract() {
        throw new Error('extracted without a list')
      },
    }))
    unknown.sweep(root)
    await unknown.idle()
    expect(asked).toBe(true)
    expect(readSource(files).extractionStatus).toBeUndefined()
  })

  it('runs one source at a time and looks again when the file changes during the extract', async () => {
    const otherId = 'source_file_def'
    const otherPath = vaultPathForObject('source', otherId)
    const otherAsset = `assets/${otherId}/Other.txt`
    const files = new Map<string, string | Uint8Array>([
      [objectPath, sourceFile()],
      [assetPath, 'first'],
      [otherPath, sourceFile({ id: otherId, assetPath: otherAsset, originalFileName: 'Other.txt', name: 'Other.txt' })],
      [otherAsset, 'second'],
    ])
    let releaseFirst: () => void = () => {}
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    let startedSecond = false
    let markFirst: () => void = () => {}
    const firstEntered = new Promise<void>((resolve) => { markFirst = resolve })
    const queue = createSourceTextExtractionQueue(memoryDeps(files, {
      async extract(input) {
        if (input.fileName === 'Note.txt') {
          markFirst()
          await gate
        } else startedSecond = true
        return extractSourceText(input)
      },
    }))
    queue.noteSource(root, sourceId)
    queue.noteSource(root, otherId)
    await firstEntered
    expect(startedSecond).toBe(false)
    releaseFirst()
    await queue.idle()
    expect(readSource(files).readableText).toBe('first')
    const otherText = files.get(otherPath)
    if (typeof otherText !== 'string') throw new Error('other source missing')
    expect((parseWorkspaceObjectForKind(otherText, 'source') as SourceRecord).readableText).toBe('second')

    let calls = 0
    files.set(objectPath, sourceFile())
    const again = createSourceTextExtractionQueue(memoryDeps(files, {
      async extract(input) {
        calls += 1
        if (calls === 1) again.notePath(root, assetPath)
        return extractSourceText(input)
      },
    }))
    again.noteSource(root, sourceId)
    await again.idle()
    expect(calls).toBe(1)
    expect(readSource(files).extractionStatus).toBe('extracted')
  })
})
