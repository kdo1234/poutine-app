/**
 * Chaos child (electron/agentRunKill.chaos.test.ts): one sandboxed-agent run
 * through the production run services (recorder, sync hold, run commit, run log,
 * the real repo write lock and git), killed with SIGKILL at a seeded point.
 *
 *   jiti electron/chaos/agentRunChild.ts <config json>
 *   config: { root, runId, files: [{ path, text }], killAt: number, killInsideGit: boolean }
 *
 * Every step boundary (a git command, a hold write, a file write, a log append)
 * is a numbered checkpoint; at checkpoint `killAt` the process SIGKILLs itself —
 * no finally blocks, no exit handlers, exactly like a kill -9. With
 * `killInsideGit` a git command is started first, so the kill lands while git
 * runs (git survives as an orphan, as it would when only Electron dies).
 */
import { appendBytesSync } from '../atomicWrite'
import { runGit as runGitCommand } from '../commandRunner'
import { join } from 'node:path'
import type { GitRunner } from '../agentRunGit'
import { createAgentRunServices } from '../agentRunServices'
import { withRepoWriteLock } from '../repoWriteLock'
import { writeVaultFileDurably } from '../vaultDurableWrite'
import { decodeJsonOrThrow, isArrayOf, isBoolean, isNumber, isShape, isString } from '../../src/domain/jsonDecode'

type Config = { root: string; runId: string; files: Array<{ path: string; text: string }>; killAt: number; killInsideGit: boolean }

const isConfig = isShape<Config>({
  root: isString,
  runId: isString,
  files: isArrayOf(isShape<{ path: string; text: string }>({ path: isString, text: isString })),
  killAt: isNumber,
  killInsideGit: isBoolean,
})
const config = decodeJsonOrThrow(process.argv[2] ?? '{}', isConfig)
let checkpoints = 0

function trace(step: string) {
  appendBytesSync(join(config.root, '..', 'checkpoints.log'), `${checkpoints} ${step}\n`)
}

/** Step boundary: SIGKILL here when it is the seeded one. */
function checkpoint(step: string) {
  checkpoints += 1
  trace(step)
  if (checkpoints === config.killAt && !(config.killInsideGit && step.startsWith('git '))) process.kill(process.pid, 'SIGKILL')
}

const runGit: GitRunner = (root, args) => {
  checkpoint(`git ${args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) ?? args[0]}`)
  // The kill lands after git has been spawned, so an orphaned git is what a killed Electron leaves (PF5, IN6).
  const killWhileGitRuns = config.killInsideGit && checkpoints === config.killAt
  return runGitCommand(root, args, killWhileGitRuns
    ? { onStarted() { setTimeout(() => process.kill(process.pid, 'SIGKILL'), 1) } }
    : {})
}

let gitQueue: Promise<unknown> = Promise.resolve()
const services = createAgentRunServices({
  runGit,
  withRepoWriteLock: (root, fn) => withRepoWriteLock(root, async (hold) => {
    checkpoint('lock held')
    return fn(hold)
  }),
  ensureGitRepo: () => Promise.resolve(),
  flushPending: () => {
    checkpoint('flush pending')
    return Promise.resolve()
  },
  // The vault write queue, as main wires it (one job at a time).
  queueVaultOperation: (_root, fn) => {
    const run = (async () => {
      // best-effort: the test harness drops a git queue that already failed
      await gitQueue.catch(() => undefined)
      return fn({ wrote: () => undefined })
    })()
    // best-effort: the test harness drops a git queue that already failed
    gitQueue = run.catch(() => undefined)
    return run
  },
  identity: () => ({ name: 'Poutine Mac', email: 'mac@poutine.local' }),
  assertSenderVaultRoot: (_event, root) => Promise.resolve(String(root)),
  broadcastRunLogged: () => { checkpoint('run logged') },
  notifyFailure: () => undefined,
})

async function main() {
  const { recorder } = services
  recorder.begin({ runId: config.runId, vaultRoot: config.root, trigger: 'schedule', agentName: 'Chaos Agent', routineId: 'routine_chaos', prompt: 'tidy the garden notes' })
  checkpoint('begun')
  for (const file of config.files) {
    const claimed = await recorder.claim(config.runId, [file.path])
    if (!claimed.ok) throw new Error(claimed.reason)
    checkpoint(`claimed ${file.path}`)
    await writeVaultFileDurably(join(config.root, file.path), file.text, { vaultRoot: config.root })
    checkpoint(`wrote ${file.path}`)
  }
  recorder.exited(config.runId, { code: 0 })
  checkpoint('exited')
  await recorder.finish(config.runId)
  checkpoint('finished')
  process.stdout.write(`done ${checkpoints}\n`)
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(3)
})
