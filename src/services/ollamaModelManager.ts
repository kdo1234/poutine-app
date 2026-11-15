/**
 * Download/delete for this device's Ollama models (Settings → On-device
 * models). Only a loopback Ollama is managed: a paired Mac's Ollama is that
 * Mac's business. Downloads run in main through the component owner
 * (electron/components/ollamaModels.ts), which downloads each model the way the
 * device-local choice (src/domain/ollamaModelSource.ts) says: from Ollama or from
 * Hugging Face. This side only asks, relays progress and edits that choice.
 */
import { writeAppSettingsPatch } from './appSettingsPatch'
import { urlHost } from '../domain/loopbackUrl'
import { ollamaModelSourceFromSettings, ollamaModelSourcePatch, type OllamaModelSourceChoice } from '../domain/ollamaModelSource'
import { ollamaPullMessage, type OllamaModelHuggingFaceSource } from '../platform/componentPlatformTypes'
import { platformApi, corePlatformApi, platformMethod } from '../platform/platformApi'
import type { EnginePrepareProgress } from './engines/engineTypes'
import { normalizeBaseUrl } from '../domain/baseUrl'
import { fetchServer, providerEndpoint } from './modelRequestHttp'
import { waitUntilOnline } from '../domain/networkReachability'
import { abortError } from '../domain/errors'
import { nowMs } from '../domain/dateKeys'

function localBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl)
  if (!urlHost(normalized).loopback) throw new Error('Models can only be downloaded or deleted on this device’s Ollama.')
  return normalized
}

let pullCounter = 0

export async function pullOllamaModel(
  model: string,
  baseUrl: string,
  options: { onProgress?: (progress: EnginePrepareProgress) => void; signal?: AbortSignal } = {},
): Promise<void> {
  const base = localBaseUrl(baseUrl)
  const api = platformApi()
  if (!api?.ollamaModelPull) throw new Error('Downloading Ollama models works in the Poutine desktop app only.')
  if (options.signal?.aborted) throw abortError('The download was cancelled.')
  // Offline: wait for the connection before the download starts (Ollama's registry or the Hugging Face source).
  await waitUntilOnline({ signal: options.signal })
  if (options.signal?.aborted) throw abortError('The download was cancelled.')
  pullCounter += 1
  const requestId = `pull-${nowMs().toString(36)}-${pullCounter}`
  const stopProgress = api.onOllamaModelPullProgress?.((event) => {
    if (event.requestId === requestId) options.onProgress?.(event.progress)
  })
  const cancel = () => void api.ollamaModelPullCancel?.(requestId)
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    const result = await api.ollamaModelPull({ requestId, model, baseUrl: base })
    if (result.ok) return
    if (result.reason === 'cancelled' && result.cancelled) throw abortError('The download was cancelled.')
    throw new Error(ollamaPullMessage(result.reason))
  } finally {
    options.signal?.removeEventListener('abort', cancel)
    stopProgress?.()
  }
}

export async function deleteOllamaModel(model: string, baseUrl: string): Promise<void> {
  const base = localBaseUrl(baseUrl)
  const response = await fetchServer(providerEndpoint(base, 'api/delete'), {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  }, 'Ollama', base)
  if (!response.ok && response.status !== 404) throw new Error(ollamaDeleteErrorText(await response.text(), response.status))
}

/** FR53: Ollama answers a failed delete with `{"error":"..."}`; show that sentence, not the JSON. */
export function ollamaDeleteErrorText(body: string, status: number): string {
  let message = ''
  try {
    const parsed: unknown = JSON.parse(body)
    if (parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string') message = parsed.error.trim()
  } catch {
    message = body.trim()
  }
  return message || `Ollama could not delete the model (HTTP ${status}).`
}

/** The device-local "download models from" choice (app settings). */
export async function readOllamaModelSourceChoice(): Promise<OllamaModelSourceChoice> {
  return ollamaModelSourceFromSettings(await corePlatformApi()?.readAppSettings())
}

/** Saves the choice; main reads it at the next download. */
export async function saveOllamaModelSourceChoice(choice: OllamaModelSourceChoice): Promise<void> {
  await writeAppSettingsPatch(ollamaModelSourcePatch(choice))
}

/** The Hugging Face source a Hugging Face download uses (null outside the desktop app). */
export async function readOllamaHuggingFaceSource(): Promise<OllamaModelHuggingFaceSource | null> {
  return (await platformMethod('ollamaModelHuggingFaceSource')?.()) ?? null
}
