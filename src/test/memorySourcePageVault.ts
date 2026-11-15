import { parseWorkspaceObjectForKind } from '../domain/objectYaml'
import type { SourceRecord } from '../domain/types'
import { createSourcePageStore, type RecognizePage, type SourcePageJob } from '../services/sourcePageStore'

/**
 * An in-memory vault for the page store whose writes answer like the vault write path:
 * create-if-absent refuses an existing file, compare-before-write refuses a changed one, and jobs
 * never overlap. `beforeJob` runs at the start of each job (a test changes the vault there, as
 * another writer would between a recognizer and its write).
 */
export function memorySourcePageVault(options: { files?: Map<string, string | Uint8Array>; recognize?: RecognizePage; beforeJob?: () => void } = {}) {
  const files = options.files ?? new Map<string, string | Uint8Array>()
  let running = false
  let clock = Date.parse('2026-11-12T10:00:00.000Z')
  let jobs = 0
  const io: SourcePageJob = {
    readText: async (path) => {
      const value = files.get(path)
      return value === undefined ? null : typeof value === 'string' ? value : new TextDecoder().decode(value)
    },
    writeText: async (path, text, expected) => {
      const current = files.get(path)
      if (expected === null && current !== undefined) throw new Error(`${path} already exists`)
      if (typeof expected === 'string' && current !== expected) throw new Error(`${path} changed on disk`)
      files.set(path, text)
    },
    writeBytes: async (path, bytes) => { files.set(path, bytes) },
    deleteFile: async (path) => { files.delete(path) },
  }
  const store = createSourcePageStore({
    now: () => new Date(clock += 1000).toISOString(),
    ...(options.recognize ? { recognize: options.recognize } : {}),
    run: async (job) => {
      if (running) throw new Error('jobs overlapped')
      running = true
      jobs += 1
      try {
        options.beforeJob?.()
        return await job(io)
      } finally { running = false }
    },
  })
  const source = (id: string) => parseWorkspaceObjectForKind(files.get(`source/${id}.toml`) as string, 'source') as SourceRecord
  return { files, store, source, jobCount: () => jobs }
}
