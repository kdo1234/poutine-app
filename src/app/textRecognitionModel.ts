/**
 * What Settings → Text recognition says about the Ollama vision model that reads page images a
 * second time (docs/camera-capture-ocr-design.md D7): whether it is installed on the Ollama this
 * Mac talks to. Pure; the section and the model inventory do the rest.
 */
import { formatNumber } from '../domain/appLocale'
import { ollamaModelKey } from '../domain/onDeviceModels'
import { normalizedOllamaBaseUrl } from '../config/appConfig'
import type { OllamaModelInventory } from '../services/aiCore'

export type OcrModelState = 'installed' | 'not-installed' | 'not-running' | 'checking' | 'no-model'

/** The model's state; `inventoryError` set (or no inventory from a finished check) means Ollama did not answer. */
export function ocrModelState(input: { model: string; baseUrl: string; inventory: OllamaModelInventory | null; inventoryError: string }): OcrModelState {
  const model = ollamaModelKey(input.model)
  if (!model) return 'no-model'
  if (input.inventoryError.trim()) return 'not-running'
  const { inventory } = input
  if (!inventory || normalizedOllamaBaseUrl(inventory.baseUrl) !== normalizedOllamaBaseUrl(input.baseUrl)) return 'checking'
  return inventory.installed.some((entry) => ollamaModelKey(entry.model || entry.name) === model) ? 'installed' : 'not-installed'
}

export function ocrModelStateText(state: OcrModelState, model: string): string {
  switch (state) {
    case 'installed': return `${model} is installed.`
    case 'not-installed': return `${model} is not installed.`
    case 'not-running': return 'Ollama is not running. Start it to read pages a second time.'
    case 'checking': return 'Checking Ollama…'
    case 'no-model': return 'Enter the name of an Ollama vision model.'
  }
}

/** The agreement threshold as a slider value: clamped to 0.5 to 0.95 and rounded to the 0.05 step. */
export function snapAgreementThreshold(value: number): number {
  const clamped = Math.min(0.95, Math.max(0.5, Number.isFinite(value) ? value : 0.7))
  return Math.round(clamped * 20) / 20
}

/** The threshold as shown beside the slider: two decimals. */
export function agreementThresholdLabel(value: number): string {
  return formatNumber(value, 2)
}
