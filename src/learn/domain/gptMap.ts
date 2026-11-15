/**
 * The whole-GPT map (PLAN.md §16.2 item 8): the pipeline stations once, with the shape of the
 * data leaving each one, and the pages under each station. Pure: the Map view renders it.
 */
import type { PackConcept } from './packTypes.ts'
import type { MasteryState } from './mastery.ts'
import { pipelineStations, stationForStep, type PipelineStation } from './pipelineStations.ts'
import { pushToMapList } from '../../domain/mapList'

/** What leaves each station, in the running example's notation (B batch, T tokens, C channels, V vocabulary). */
const stationOutput: Record<PipelineStation, string> = {
  text: 'a string: "the cat sat on the"',
  tokens: 'token ids, shape (B, T)',
  vectors: 'vectors, shape (B, T, C)',
  normalize: 'rescaled vectors, (B, T, C)',
  attention: 'context mixed in, (B, T, C)',
  MLP: 'each token processed, (B, T, C)',
  blocks: '(B, T, C), after n_layer blocks',
  logits: 'one score per word, (B, T, V)',
  loss: 'one number: how wrong',
  gradients: 'one slope per parameter',
  update: 'slightly better parameters',
  sample: 'one chosen id per row, (B, 1)',
  generate: 'the text, one token longer: (B, T + 1)',
  'post-train': 'the same model, taught to answer',
  modern: 'the same pipeline, with modern parts',
  'beyond text': 'images, video, sound and worlds as tokens',
  decide: 'typed answers with probabilities, in one pass',
  inside: 'features and circuits a person can read',
  build: 'an app around the model: API calls and retrieval',
}

/** Stations after `generate` branch off the core line rather than continuing it. */
const branchStations: readonly PipelineStation[] = ['post-train', 'modern', 'beyond text', 'decide', 'inside', 'build']

export interface MapStation {
  station: PipelineStation
  output: string
  pages: PackConcept[]
  branch: boolean
}

/** Stations in pipeline order with their pages (in path order); stations with no page of their own are left out. */
export function gptMapStations(concepts: readonly PackConcept[]): MapStation[] {
  const byStation = new Map<PipelineStation, PackConcept[]>()
  for (const concept of [...concepts].sort((a, b) => a.order - b.order)) {
    const station = stationForStep(concept.step)
    pushToMapList(byStation, station, concept)
  }
  return pipelineStations
    .filter((station) => (byStation.get(station)?.length ?? 0) > 0)
    .map((station) => ({ station, output: stationOutput[station], pages: byStation.get(station) ?? [], branch: branchStations.includes(station) }))
}

/** A station's overall state: mastered only if every page is; done if every page is at least done; started if any page is. */
export function stationMastery(statuses: readonly MasteryState[]): MasteryState {
  if (statuses.length === 0) return 'not-started'
  if (statuses.every((status) => status === 'mastered')) return 'mastered'
  if (statuses.every((status) => status === 'done' || status === 'mastered')) return 'done'
  if (statuses.some((status) => status !== 'not-started')) return 'in-progress'
  return 'not-started'
}

/** Mean recall of the pages that have one, or null. */
export function stationRecall(recalls: readonly (number | null)[]): number | null {
  const known = recalls.filter((recall): recall is number => recall !== null)
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : null
}
