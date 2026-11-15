import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../electron.vite.config'

type MainEntries = Record<string, string>
const main = (config as unknown as { main: { build: { lib: { entry: MainEntries }; rollupOptions: { output: { entryFileNames: string } } } } }).main.build

describe('the packaged main build entries', () => {
  // Without out/main/openFileScanWorker.js the darwin lock sweep answers unknown and keeps every stale lock.
  it('builds the open-file scan worker beside main.js, named as electron/openFileHolders.ts starts it', () => {
    const entries = main.lib.entry
    expect(Object.keys(entries)).toEqual(expect.arrayContaining(['main', 'indexService', 'indexWriterWorker', 'indexReaderWorker', 'openFileScanWorker']))
    const worker = entries.openFileScanWorker ?? ''
    expect(basename(worker)).toBe('openFileScanWorker.ts')
    expect(existsSync(worker)).toBe(true)
    expect(main.rollupOptions.output.entryFileNames).toBe('[name].js')
  })
})
