import catalog from './onDeviceModelCatalog.json' with { type: 'json' }

/**
 * On-device speech weights Poutine can launch on a Mac, with the published
 * file sizes used as catalog `sizeBytes`. The memory gate is weights + the
 * shared engine overhead + margin (see catalogMemoryEstimate / memoryFits).
 *
 * Sizes are the Hugging Face file sizes, not rounded
 * marketing figures:
 * - mlx-community/distil-whisper-large-v3 `weights.npz` (F16, MIT)
 * - distil-whisper/distil-large-v3-ggml `ggml-distil-large-v3.bin` (F16, MIT)
 * - Mediform/canary-1b-v2-mlx-q8 `model.safetensors` (Q8 of nvidia/canary-1b-v2, CC-BY-4.0)
 * - ibm-granite/granite-speech-4.1-2b-plus three BF16 safetensors shards (Apache-2.0)
 *
 * The component owner downloads each of these at the revision and sha256 pinned in
 * components/locks/huggingface-weights.lock.json (electron/components/huggingFaceWeights.ts).
 */
const speechModels = catalog.speechModels
const speechRows = catalog.models as ReadonlyArray<{ id: string; sizeBytes?: number }>

/** The catalog row's size of a speech weight; a row the JSON lacks fails at load, never as a zero. */
function speechBytes(id: string): number {
  const bytes = speechRows.find((row) => row.id === id)?.sizeBytes
  if (!bytes) throw new Error(`onDeviceModelCatalog.json has no sizeBytes for the speech model ${id}`)
  return bytes
}

// The ids are written once, in the catalog's `speechModels` (check-concern-owners model-id-literal); the sizes are the model rows'.
export const whisperTurboMlxId = speechModels.whisperTurboMlx
export const distilWhisperMlxId = speechModels.distilWhisperMlx
export const distilWhisperMlxBytes = speechBytes(distilWhisperMlxId)
export const distilWhisperGgmlId = speechModels.distilWhisperGgml
export const distilWhisperGgmlBytes = speechBytes(distilWhisperGgmlId)
export const canaryMlxId = speechModels.canaryMlx
export const canaryMlxBytes = speechBytes(canaryMlxId)
export const graniteSpeechId = speechModels.graniteSpeech
export const graniteSpeechBytes = speechBytes(graniteSpeechId)
