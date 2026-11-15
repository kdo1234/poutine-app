import type { ModelConfig } from '../domain/types'
import { listOllamaModels, modelSelectKey, normalizedOllamaBaseUrl, unloadOllamaModel, warmOllamaModel, type OllamaModelInventory } from './ai'
import { errorMessage } from '../domain/errors'
import { serialChain } from '../domain/keyedSerial'

export type OllamaModelQueueEvent =
  | { type: 'queued'; model: ModelConfig; activeRequests: number }
  | { type: 'switching'; model: ModelConfig; loadedModels: string[] }
  | { type: 'unloading'; model: ModelConfig; loadedModel: string }
  | { type: 'warming'; model: ModelConfig }
  | { type: 'ready'; model: ModelConfig }
  | { type: 'restarting'; model: ModelConfig; reason: string }

/** A restart that could not run here answers ok: false; one that failed rejects. */
type RestartResult = { ok: true } | { ok: false; reason: 'unsupported-platform' }

type OllamaModelQueueDependencies = {
  listModels?: (baseUrl?: string, signal?: AbortSignal) => Promise<OllamaModelInventory>
  unloadModel?: (model: ModelConfig) => Promise<void>
  warmModel?: (model: ModelConfig) => Promise<void>
  restartOllama?: () => Promise<RestartResult>
  delay?: (ms: number) => Promise<void>
}

type OllamaModelQueueRunOptions = {
  onEvent?: (event: OllamaModelQueueEvent) => void
}

function loadedModelName(value: { name?: string; model?: string }) {
  return value.model?.trim() || value.name?.trim() || ''
}

export class OllamaModelQueue {
  private gate = serialChain()
  private activeRequests = 0
  private currentLoadedKey = ''
  private idleResolvers: Array<() => void> = []
  private readonly deps: Required<Omit<OllamaModelQueueDependencies, 'restartOllama'>> & Pick<OllamaModelQueueDependencies, 'restartOllama'>

  constructor(deps: OllamaModelQueueDependencies = {}) {
    this.deps = {
      listModels: deps.listModels ?? listOllamaModels,
      unloadModel: deps.unloadModel ?? unloadOllamaModel,
      warmModel: deps.warmModel ?? warmOllamaModel,
      delay: deps.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      ...(deps.restartOllama ? { restartOllama: deps.restartOllama } : {}),
    }
  }

  async withModel<T>(model: ModelConfig, operation: () => Promise<T>, options: OllamaModelQueueRunOptions = {}): Promise<T> {
    if (model.provider !== 'ollama') return operation()
    const release = await this.acquire(model, options)
    try {
      return await operation()
    } finally {
      release()
    }
  }

  async ensureModel(model: ModelConfig, options: OllamaModelQueueRunOptions = {}) {
    await this.withModel(model, () => Promise.resolve(undefined), options)
  }

  private async acquire(model: ModelConfig, options: OllamaModelQueueRunOptions) {
    return this.gate.run(async () => {
      const targetKey = this.loadedKey(model)
      if (this.currentLoadedKey !== targetKey || this.activeRequests === 0) {
        options.onEvent?.({ type: 'queued', model, activeRequests: this.activeRequests })
        await this.waitForIdle()
        await this.switchToModel(model, targetKey, options)
      }
      this.activeRequests += 1
      let released = false
      return () => {
        if (released) return
        released = true
        this.activeRequests = Math.max(0, this.activeRequests - 1)
        if (this.activeRequests === 0) {
          const resolvers = this.idleResolvers.splice(0)
          resolvers.forEach((resolve) => resolve())
        }
      }
    })
  }

  private async waitForIdle() {
    if (this.activeRequests === 0) return
    await new Promise<void>((resolve) => this.idleResolvers.push(resolve))
  }

  private async switchToModel(model: ModelConfig, targetKey: string, options: OllamaModelQueueRunOptions) {
    try {
      await this.switchToModelOnce(model, targetKey, options)
    } catch (error) {
      if (!this.deps.restartOllama) throw error
      options.onEvent?.({ type: 'restarting', model, reason: errorMessage(error) })
      // A restart that fails or cannot run here leaves the switch's own error as the one to report.
      // best-effort: a failed restart leaves the switch's own error
      const restarted = await this.deps.restartOllama().catch(() => null)
      if (!restarted?.ok) throw error
      await this.waitForOllama(model)
      await this.switchToModelOnce(model, targetKey, options)
    }
  }

  private async switchToModelOnce(model: ModelConfig, targetKey: string, options: OllamaModelQueueRunOptions) {
    const baseUrl = normalizedOllamaBaseUrl(model.baseUrl)
    const inventory = await this.deps.listModels(baseUrl)
    const loadedModels = inventory.loaded.map(loadedModelName).filter(Boolean)
    options.onEvent?.({ type: 'switching', model, loadedModels })

    for (const loadedModel of loadedModels.filter((name) => name !== model.model)) {
      options.onEvent?.({ type: 'unloading', model, loadedModel })
      await this.deps.unloadModel({ provider: 'ollama', model: loadedModel, baseUrl })
    }

    options.onEvent?.({ type: 'warming', model })
    await this.deps.warmModel(model)
    this.currentLoadedKey = targetKey
    options.onEvent?.({ type: 'ready', model })
  }

  private async waitForOllama(model: ModelConfig) {
    const baseUrl = normalizedOllamaBaseUrl(model.baseUrl)
    let lastError: unknown
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await this.deps.listModels(baseUrl)
        return
      } catch (error) {
        lastError = error
        await this.deps.delay(1_000)
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Ollama did not restart.')
  }

  private loadedKey(model: ModelConfig) {
    return `${normalizedOllamaBaseUrl(model.baseUrl)}:${modelSelectKey(model)}`
  }
}
