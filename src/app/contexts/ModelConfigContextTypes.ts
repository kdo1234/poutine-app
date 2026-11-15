/**
 * The ModelConfigContext value contract (CH15): the Api types live here so the hooks
 * module and consumers import them without importing the provider module.
 */
import type { Dispatch, SetStateAction } from 'react'
import type { ModelConfig, TranscriptBackend, TranscriptLanguage } from '../../domain/types'

export interface ModelConfigApi {
  selectedModel: ModelConfig
  setSelectedModel: Dispatch<SetStateAction<ModelConfig>>
  ollamaBaseUrl: string
  setOllamaBaseUrl: Dispatch<SetStateAction<string>>
  /** Ollama embedding model for local semantic search; '' disables embedding. */
  embeddingModel: string
  setEmbeddingModel: Dispatch<SetStateAction<string>>
  transcriptBackend: TranscriptBackend
  setTranscriptBackend: Dispatch<SetStateAction<TranscriptBackend>>
  transcriptLanguage: TranscriptLanguage
  setTranscriptLanguage: Dispatch<SetStateAction<TranscriptLanguage>>
  transcriptOnDeviceOnly: boolean
  setTranscriptOnDeviceOnly: Dispatch<SetStateAction<boolean>>
}
