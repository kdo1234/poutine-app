import { boundedCache } from '../domain/boundedCache'
import { harnessRegistry } from '../domain/harnessRegistry'
import type { ModelConfig } from '../domain/types'
import { ollamaModelTakesImages } from './ai'

/**
 * How a model takes an attached image (slice B `capabilities.input`, D11): `native` as an image
 * part, `text` as the text Apple Vision reads from it, `tool` through the coding agent's
 * `read_source` MCP tool (list_message_sources and read_source are wired). `known` is false when the provider can't say (an OpenAI-compatible
 * server, an Ollama without `capabilities`): the model is then treated as text only, and the
 * composer's note says it was assumed.
 */
export type ModelImageInput = { image: 'native' | 'text' | 'tool'; known: boolean }

export type ModelImageInputDeps = {
  ollamaTakesImages: (model: string, baseUrl?: string) => Promise<boolean | null>
}

const ollamaVisionAnswers = boundedCache<string, Promise<boolean | null>>(64)

export async function modelImageInput(model: Pick<ModelConfig, 'provider' | 'model' | 'baseUrl'>, deps?: ModelImageInputDeps): Promise<ModelImageInput> {
  const image = harnessRegistry[model.provider].capabilities.input.image
  if (image === 'native') return { image: 'native', known: true }
  if (image === 'tool') return { image: 'tool', known: true }
  if (image === 'none') return { image: 'text', known: model.provider !== 'openaiCompatible' }
  const key = `${model.baseUrl ?? ''}\n${model.model}`
  let answer = ollamaVisionAnswers.get(key)
  if (!answer) {
    answer = (deps ?? { ollamaTakesImages: ollamaModelTakesImages }).ollamaTakesImages(model.model, model.baseUrl)
    ollamaVisionAnswers.set(key, answer)
  }
  let takes: boolean | null
  try {
    takes = await answer
  } catch (error) {
    // A failed answer is asked again next time.
    ollamaVisionAnswers.invalidate(key)
    throw error
  }
  return takes === null ? { image: 'text', known: false } : { image: takes ? 'native' : 'text', known: true }
}

/** The composer's capability note for a model that gets images as text, or '' when it sees them. */
export function imageInputNote(modelLabel: string, input: ModelImageInput): string {
  if (input.image !== 'text') return ''
  return input.known
    ? `${modelLabel} can't see images. It gets the text Apple Vision reads from them.`
    : `${modelLabel} doesn't say it can see images, so it gets the text Apple Vision reads from them.`
}
