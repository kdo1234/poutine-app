/**
 * The page store in the main process (src/services/sourcePageStore.ts): one `run` job of the
 * vault's write queue per operation, so every file of it is written through the queue's own apply
 * and committed with it (STORE-9). The queue runs one job at a time, so a compare-before-write
 * checked inside the job holds until its write (READ-3). For main-side writers of image sources:
 * the source text extraction queue's Ollama runs (CAM-5) and any intake main owns.
 */
import { contentRevision } from '../src/domain/contentRevision'
import { createSourcePageStore, type RecognizePage, type SourcePageStore, type SourcePageStorePort } from '../src/services/sourcePageStore'
import { checkVaultWritePrecondition } from '../src/services/vaultWritePrecondition'
import type { VaultWriteQueue } from './vaultWriteQueue'

export type MainSourcePageDeps = {
  queue: Pick<VaultWriteQueue, 'run'>
  /** A vault-relative file's text, null when absent. */
  readText: (path: string) => Promise<string | null>
  now: () => string
  /** Apple Vision through the speech helper: the default recognizer of every create and append (D6). */
  recognize?: RecognizePage | null
}

function mainSourcePagePort(deps: MainSourcePageDeps): SourcePageStorePort {
  return {
    now: deps.now,
    ...(deps.recognize ? { recognize: deps.recognize } : {}),
    run: (job) => deps.queue.run('source-pages', (context) => job({
      readText: deps.readText,
      async writeText(path, text, expected) {
        if (expected !== undefined) {
          const check = checkVaultWritePrecondition(await deps.readText(path), expected === null ? null : contentRevision(expected))
          if (!check.ok) throw new Error(`${path} changed on disk since it was opened; it was not overwritten. Reopen it and edit again.`)
        }
        await context.writeText(path, text)
      },
      writeBytes: (path, bytes) => context.writeBinary(path, bytes),
      deleteFile: (path) => context.deleteFile(path),
    })),
  }
}

export function mainSourcePageStore(deps: MainSourcePageDeps): SourcePageStore {
  return createSourcePageStore(mainSourcePagePort(deps))
}
