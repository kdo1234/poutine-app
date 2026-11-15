import { useMemo, useState, type ReactNode } from 'react'
import type { ModelConfig, TranscriptBackend, TranscriptLanguage } from '../../domain/types'
import { defaultModelForDeviceClass, transcriptBackendFromSettings } from '../appState'
import { getDeviceClass } from '../deviceClass'
import { defaultOllamaBaseUrl, defaultOllamaEmbeddingModel } from '../../services/ai'
import { ModelConfigInnerProvider } from './ModelConfigContextHooks'
import type { ModelConfigApi } from './ModelConfigContextTypes'

export interface ModelConfigProviderProps {
  children: ReactNode
}

export function ModelConfigProvider({ children }: ModelConfigProviderProps) {
  const [selectedModel, setSelectedModel] = useState<ModelConfig>(() => defaultModelForDeviceClass(getDeviceClass()))
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(defaultOllamaBaseUrl)
  const [embeddingModel, setEmbeddingModel] = useState(defaultOllamaEmbeddingModel)
  const [transcriptBackend, setTranscriptBackend] = useState<TranscriptBackend>(() => transcriptBackendFromSettings(undefined, getDeviceClass()))
  const [transcriptLanguage, setTranscriptLanguage] = useState<TranscriptLanguage>('en')
  const [transcriptOnDeviceOnly, setTranscriptOnDeviceOnly] = useState(true)
  const value = useMemo<ModelConfigApi>(() => ({
    selectedModel,
    setSelectedModel,
    ollamaBaseUrl,
    setOllamaBaseUrl,
    embeddingModel,
    setEmbeddingModel,
    transcriptBackend,
    setTranscriptBackend,
    transcriptLanguage,
    setTranscriptLanguage,
    transcriptOnDeviceOnly,
    setTranscriptOnDeviceOnly,
  }), [
    selectedModel,
    ollamaBaseUrl,
    embeddingModel,
    transcriptBackend,
    transcriptLanguage,
    transcriptOnDeviceOnly,
  ])
  return <ModelConfigInnerProvider value={value}>{children}</ModelConfigInnerProvider>
}
