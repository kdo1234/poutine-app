/**
 * The models a coding agent's CLI lists, for chat's agent pill (src/domain/codingAgentModels.ts).
 * Codex: the pinned CLI's `codex debug models`. Copilot: a short-lived SDK client's `listModels()`,
 * started and stopped like a run's (its process set kills the CLI's children). Claude Code lists
 * nothing here: its aliases are the catalog, and listing versions needs a live sandboxed session.
 * A listing is kept for ten minutes per agent; a failure is not kept.
 */
import { tmpdir } from 'node:os'
import type { CodingAgentId } from '../src/domain/codingAgentHarness'
import { codexModelOptions, copilotModelOptions, type CodingAgentModelListResult, type CodingAgentModelOption } from '../src/domain/codingAgentModels'
import { runCommand } from './commandRunner'
import { codexCliExecutablePath, copilotRuntimePath } from './codingAgentBinaries'
import { createCodexProcessSet, forgetCodexProcessSet, installCodexSpawnHook, shutdownCopilot, withCodexProcessSet } from './codingAgentDrive'
import { copilotClientOptions } from './codingAgentPolicy'

const listTimeoutMs = 30_000
const keepMs = 10 * 60_000

type CopilotListingClient = {
  start: () => Promise<void>
  listModels: () => Promise<unknown>
  stop: () => Promise<unknown>
  forceStop?: () => Promise<void>
}

export type CodingAgentModelCatalogDeps = {
  /** The run environment for this agent (electron/codingAgentEnv.ts with the corporate network). */
  env: (provider: CodingAgentId) => Record<string, string> | Promise<Record<string, string>>
  /** Test overrides. */
  listCodex?: (env: Record<string, string>) => Promise<unknown>
  copilotClient?: (env: Record<string, string>) => CopilotListingClient
  now?: () => number
}

async function listCodexCatalog(env: Record<string, string>): Promise<unknown> {
  const result = await runCommand(codexCliExecutablePath(), ['debug', 'models'], { cwd: tmpdir(), userCliEnv: env, timeoutMs: listTimeoutMs })
  if (result.code !== 0) throw new Error(`codex debug models exited with ${result.code}`)
  return JSON.parse(result.stdout) as unknown
}

async function listCopilotCatalog(env: Record<string, string>, make?: CodingAgentModelCatalogDeps['copilotClient']): Promise<unknown> {
  const runtimePath = copilotRuntimePath()
  const watched = createCodexProcessSet(runtimePath, 'coding-agent')
  const release = installCodexSpawnHook()
  try {
    return await withCodexProcessSet(watched, async () => {
      const client: CopilotListingClient = make
        ? make(env)
        : new (await import('@github/copilot-sdk')).CopilotClient(copilotClientOptions({ cwd: tmpdir(), env, runtimePath }))
      try {
        await client.start()
        return await client.listModels()
      } finally {
        await shutdownCopilot(client, false)
      }
    })
  } finally {
    forgetCodexProcessSet(watched)
    release()
  }
}

export function createCodingAgentModelCatalog(deps: CodingAgentModelCatalogDeps) {
  const kept = new Map<CodingAgentId, { at: number; models: CodingAgentModelOption[] }>()
  const pending = new Map<CodingAgentId, Promise<CodingAgentModelListResult>>()
  const now = deps.now ?? Date.now

  async function fetchModels(provider: CodingAgentId): Promise<CodingAgentModelListResult> {
    if (provider === 'claude-code') return { ok: true, models: [] }
    try {
      const env = await deps.env(provider)
      const models = provider === 'codex'
        ? codexModelOptions(await (deps.listCodex ?? listCodexCatalog)(env))
        : copilotModelOptions(await listCopilotCatalog(env, deps.copilotClient))
      kept.set(provider, { at: now(), models })
      return { ok: true, models }
    } catch {
      // best-effort: the pill keeps the default model and says the listing failed (codingAgentModelListFailure)
      return { ok: false, reason: 'list-failed' as const }
    }
  }

  return {
    list(provider: unknown): Promise<CodingAgentModelListResult> {
      if (provider !== 'claude-code' && provider !== 'codex' && provider !== 'copilot') {
        return Promise.resolve({ ok: false, reason: 'unknown-agent' as const })
      }
      const hit = kept.get(provider)
      if (hit && now() - hit.at < keepMs) return Promise.resolve({ ok: true, models: hit.models })
      const running = pending.get(provider)
      if (running) return running
      const next = fetchModels(provider).finally(() => pending.delete(provider))
      pending.set(provider, next)
      return next
    },
  }
}
