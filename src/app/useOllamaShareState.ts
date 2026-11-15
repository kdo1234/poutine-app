import { ollamaShareState, type OllamaShareState } from '../domain/ollamaShare'
import { settingStore } from '../services/settingStore'
import { useAppSetting } from './useAppSetting'

/** The Ollama share now, from the switch and the configured Ollama address (the same rule electron/ollamaShare.ts sends). */
export function useOllamaShareState(): OllamaShareState {
  const ollamaShareEnabled = useAppSetting(settingStore('ollamaShareEnabled'))
  const ollamaBaseUrl = useAppSetting(settingStore('ollamaBaseUrl'))
  return ollamaShareState({ ollamaShareEnabled, ollamaBaseUrl })
}
