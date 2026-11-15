/**
 * The renderer's way into the component owner. The renderer only asks; main
 * validates the request, runs the owner and streams progress back to the window
 * that asked. A closed window cancels its downloads.
 */
import { componentsActionFailure, ollamaPullFailure, type ComponentFeature, type ComponentSourceEcosystem, type ComponentSourceSaveRequest, type OllamaModelHuggingFaceSource, type OllamaModelPullProgressEvent, type OllamaModelPullRequest, type OllamaModelPullResult } from '../../src/platform/componentPlatformTypes'
import type { ComponentsHost } from './componentsHost'
import type { SourceSettings } from './sourceSettings'
import { componentEcosystems, sourceUrl } from './componentSources'
import { pullOllamaModel, type OllamaModelDeps } from './ollamaModels'
import { isAbortError } from '../../src/domain/errors.ts'
import type { IpcRegistrar } from '../../src/platform/ipcChannels'
import { sendIpcEvent } from '../ipcEvents'

export type ComponentsIpcSender = {
  send: (channel: string, payload: unknown) => void
  isDestroyed: () => boolean
  once?: (event: 'destroyed', listener: () => void) => void
}

export const ollamaPullProgressChannel = 'components:ollama-pull-progress'

function pullRequest(raw: unknown): OllamaModelPullRequest | null {
  const value = raw as Partial<OllamaModelPullRequest> | null
  if (!value || typeof value !== 'object') return null
  const { requestId, model, baseUrl } = value
  if (typeof requestId !== 'string' || !/^[\w-]{1,100}$/u.test(requestId)) return null
  if (typeof model !== 'string' || !model || model.length > 200 || typeof baseUrl !== 'string') return null
  return { requestId, model, baseUrl }
}

export function createOllamaPullHost(deps: OllamaModelDeps) {
  const pulls = new Map<string, AbortController>()

  async function pull(sender: ComponentsIpcSender, raw: unknown): Promise<OllamaModelPullResult> {
    const request = pullRequest(raw)
    if (!request) return ollamaPullFailure('invalid-request')
    if (pulls.has(request.requestId)) return ollamaPullFailure('already-running')
    const controller = new AbortController()
    pulls.set(request.requestId, controller)
    sender.once?.('destroyed', () => controller.abort())
    try {
      await pullOllamaModel(deps, {
        model: request.model,
        baseUrl: request.baseUrl,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!sender.isDestroyed()) sendIpcEvent(sender, ollamaPullProgressChannel, { requestId: request.requestId, progress } satisfies OllamaModelPullProgressEvent)
        },
      })
      return { ok: true }
    } catch (error) {
      if (isAbortError(error, controller.signal)) return ollamaPullFailure('cancelled')
      return ollamaPullFailure('failed')
    } finally {
      pulls.delete(request.requestId)
    }
  }

  function cancel(requestId: unknown): void {
    if (typeof requestId === 'string') pulls.get(requestId)?.abort()
  }

  /** The Hugging Face source a Hugging Face download uses, for Settings to show. */
  function huggingFaceSource(): OllamaModelHuggingFaceSource {
    const sources = deps.sources()
    return { url: sourceUrl(sources, 'huggingface'), custom: Boolean(sources.huggingface) }
  }

  return { pull, cancel, huggingFaceSource }
}

export type OllamaPullHost = ReturnType<typeof createOllamaPullHost>

type IpcLike = Pick<IpcRegistrar<{ sender: ComponentsIpcSender }>, 'handle'>

export function registerComponentsIpc(ipc: IpcLike, host: OllamaPullHost): void {
  ipc.handle('components:ollama-pull', (event, request) => host.pull(event.sender, request))
  ipc.handle('components:ollama-pull-cancel', (_event, requestId) => host.cancel(requestId))
  ipc.handle('components:ollama-huggingface-source', () => host.huggingFaceSource())
}

/** Broadcast to every window when a component install changes state; windows re-read the features they show. */
export const componentsChangedChannel = 'components:changed'

export function componentFeature(raw: unknown): ComponentFeature | null {
  const value = raw as Record<string, unknown> | null
  if (!value || typeof value !== 'object') return null
  if (value.kind === 'agent-runtime') return { kind: 'agent-runtime' }
  if (value.kind === 'mlx-chat' && typeof value.model === 'string' && /^[\w.-]+\/[\w.-]+$/u.test(value.model)) return { kind: 'mlx-chat', model: value.model }
  if (value.kind === 'transcript' && typeof value.backend === 'string' && /^[a-z-]{1,40}$/u.test(value.backend)) return { kind: 'transcript', backend: value.backend }
  return null
}

const componentIdPattern = /^[a-z0-9][a-z0-9-]{0,99}$/u

function componentId(raw: unknown): string | null {
  return typeof raw === 'string' && componentIdPattern.test(raw) ? raw : null
}

function componentIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.slice(0, 200).map(componentId).filter((id): id is string => id !== null) : []
}

function sourceEcosystem(raw: unknown): ComponentSourceEcosystem | null {
  return (componentEcosystems as readonly unknown[]).includes(raw) ? raw as ComponentSourceEcosystem : null
}

function optionalText(raw: unknown, max = 2000): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  return typeof raw === 'string' && raw.length <= max ? raw : undefined
}

export function sourceSaveRequest(raw: unknown): ComponentSourceSaveRequest | null {
  const value = raw as Record<string, unknown> | null
  if (!value || typeof value !== 'object') return null
  const ecosystem = sourceEcosystem(value.ecosystem)
  const url = optionalText(value.url)
  if (!ecosystem || url === undefined) return null
  const token = optionalText(value.token, 8192)
  return { ecosystem, url, ...(typeof token === 'string' ? { token } : {}) }
}

const invalid = componentsActionFailure('invalid-request')

/** Settings -> Components: the rows and their actions, the features' state, and the download sources. */
export function registerComponentsPaneIpc(ipc: IpcLike, host: ComponentsHost, sources: SourceSettings, reveal: (path: string) => void): void {
  ipc.handle('components:feature-status', (_event, raw) => {
    const feature = componentFeature(raw)
    return feature ? host.status(feature) : null
  })
  ipc.handle('components:pane-status', () => host.paneStatus())
  ipc.handle('components:install', (_event, raw) => host.install(componentIds(raw)))
  ipc.handle('components:cancel', (_event, raw) => {
    const id = componentId(raw)
    if (id) host.cancel(id)
  })
  ipc.handle('components:cancel-all', () => host.cancelAll())
  ipc.handle('components:remove', (_event, raw) => {
    const id = componentId(raw)
    return id ? host.remove(id) : invalid
  })
  ipc.handle('components:verify', (_event, raw) => {
    const id = componentId(raw)
    return id ? host.verify(id) : invalid
  })
  ipc.handle('components:check-again', () => host.recheck())
  ipc.handle('components:show-in-finder', (_event, raw) => {
    const id = componentId(raw)
    const path = id ? host.revealPath(id) : null
    if (path) reveal(path)
    return path ? { ok: true } : componentsActionFailure('nothing-installed')
  })
  ipc.handle('components:sources-status', () => sources.status())
  ipc.handle('components:sources-save', (_event, raw) => {
    const request = sourceSaveRequest(raw)
    return request ? sources.save(request) : invalid
  })
  ipc.handle('components:sources-test', (event, raw) => {
    const ecosystem = sourceEcosystem(raw)
    if (!ecosystem) return { ok: false, host: '', message: 'That source is not known.' }
    const controller = new AbortController()
    event.sender.once?.('destroyed', () => controller.abort())
    return sources.test(ecosystem, controller.signal)
  })
}
