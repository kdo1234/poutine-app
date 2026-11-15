/**
 * State behind Settings -> On-device models' "Download models from" control and the
 * per-model overrides (item 9.2c): the device-local choice in app settings and the
 * Hugging Face source main would use. Owned by OnDeviceModelsSettings; main reads the
 * same setting when it installs, so `saved()` must settle before a download starts.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { ollamaModelSourceFromSettings, withOllamaModelOverride, type OllamaModelSource, type OllamaModelSourceChoice } from '../domain/ollamaModelSource'
import type { OllamaModelHuggingFaceSource } from '../platform/componentPlatformTypes'
import { readOllamaHuggingFaceSource, readOllamaModelSourceChoice, saveOllamaModelSourceChoice } from '../services/ollamaModelManager'

export function useOllamaModelSource() {
  const [choice, setChoice] = useState<OllamaModelSourceChoice>(() => ollamaModelSourceFromSettings(null))
  const [huggingFace, setHuggingFace] = useState<OllamaModelHuggingFaceSource | null>(null)
  const pendingSave = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    let disposed = false
    void (async () => {
      const pending = readOllamaModelSourceChoice()
      let value: Awaited<typeof pending>
      try {
        value = await pending
      } catch {
        // best-effort: a missing model-source choice keeps the default
        return
      }
      if (!disposed) setChoice(value)
    })()
    void (async () => {
      const pending = readOllamaHuggingFaceSource()
      let value: Awaited<typeof pending>
      try {
        value = await pending
      } catch {
        // best-effort: a missing Hugging Face source keeps none
        return
      }
      if (!disposed) setHuggingFace(value)
    })()
    return () => { disposed = true }
  }, [])

  const save = useCallback((next: OllamaModelSourceChoice) => {
    setChoice(next)
    pendingSave.current = (async () => {
      try {
        await pendingSave.current
        return await saveOllamaModelSourceChoice(next)
      } catch (error: unknown) {
        reportUiPromiseFailure(error)
        return undefined
      }
    })()
  }, [])

  return {
    choice,
    huggingFace,
    setDefault: (source: OllamaModelSource) => save({ ...choice, default: source }),
    setOverride: (tag: string, source: OllamaModelSource | 'default') => save(withOllamaModelOverride(choice, tag, source)),
    resetOverrides: () => save({ ...choice, overrides: {} }),
    /** Settles once every change so far is written. */
    saved: () => pendingSave.current,
  }
}
