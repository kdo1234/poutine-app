/**
 * Child for electron/repoWriteLock.test.ts: takes the real repo write lock in its own
 * process, logs when it enters and leaves, so the test can check that waiters racing to
 * reclaim one stale lock never hold it at the same time (SYNC-3).
 *
 *   jiti electron/chaos/repoWriteLockChild.ts <config json>
 *   config: { root, log, label, holdMs }
 */
import { appendBytesSync } from '../atomicWrite'
import { withRepoWriteLock } from '../repoWriteLock'
import { decodeJsonOrThrow, isNumber, isShape, isString } from '../../src/domain/jsonDecode'
import { nowMs } from '../../src/domain/dateKeys'

type Config = { root: string; log: string; label: string; holdMs: number }

const config = decodeJsonOrThrow(process.argv[2] ?? '{}', isShape<Config>({ root: isString, log: isString, label: isString, holdMs: isNumber }))

void withRepoWriteLock(config.root, async () => {
  appendBytesSync(config.log, `enter ${config.label} ${nowMs()}\n`)
  await new Promise((resolve) => setTimeout(resolve, config.holdMs))
  appendBytesSync(config.log, `exit ${config.label} ${nowMs()}\n`)
})
