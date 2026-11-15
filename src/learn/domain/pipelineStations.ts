/**
 * The GPT pipeline stations shown in the concept header's "you are here" strip
 * (PLAN.md §12.5, criticality.md §5's page template): text → tokens → vectors →
 * normalize → attention → MLP → blocks → logits → loss → gradients → update |
 * sample → generate | post-train | modern | beyond text | decide | inside | build.
 *
 * One coarse station per curriculum step (`PackConcept.step`, 0-based per
 * PLAN.md §12.3's 28-step path) rather than per concept — a step that pulls in
 * several ids (e.g. step 6's residual/MLP/transformer-block, or step 9's whole
 * backprop cluster) still shows a single "you are here" position. Several
 * consecutive steps deliberately share a station: every post-training step
 * (15-22, "From GPT-2 to ChatGPT") maps to `post-train`, and every Phase 4
 * step (23-27, "What changed since GPT-2") maps to `modern`, and every Phase 5
 * trail step (28-38, images, video, sound, worlds, self-supervised learning, 3D scenes) maps to
 * `beyond text`, and phase 6 (step 39, decision models) maps to `decide` — those
 * phases are coarse-grained in the strip even though they're several pages deep.
 */

export const pipelineStations = [
  'text',
  'tokens',
  'vectors',
  'normalize',
  'attention',
  'MLP',
  'blocks',
  'logits',
  'loss',
  'gradients',
  'update',
  'sample',
  'generate',
  'post-train',
  'modern',
  'beyond text',
  'decide',
  'inside',
  'build',
] as const

export type PipelineStation = (typeof pipelineStations)[number]

/** `PackConcept.step` (0-based, PLAN.md §12.3) → its pipeline station. Index = step number. */
const stepStationTable: readonly [PipelineStation, ...PipelineStation[]] = [
  'text', // 0  The whole GPT in one picture
  'tokens', // 1  Text into numbers
  'tokens', // 2  Training examples
  'vectors', // 3  Ids into vectors
  'normalize', // 4  Normalize
  'attention', // 5  Attention
  'blocks', // 6  Finish the block
  'logits', // 7  Predictions
  'loss', // 8  Measure how wrong
  'gradients', // 9  Make it less wrong
  'update', // 10 Train better
  'update', // 11 The training loop
  'sample', // 12 Pick the next token
  'generate', // 13 Generate text
  'generate', // 14 Make generation efficient
  'post-train', // 15 The post-training map
  'post-train', // 16 Teach it to chat
  'post-train', // 17 Fine-tune cheaply
  'post-train', // 18 Human preferences
  'post-train', // 19 Optimize for the reward
  'post-train', // 20 Skip the RL
  'post-train', // 21 Reasoning models
  'post-train', // 22 Small models from big ones
  'modern', // 23 Modern building blocks
  'modern', // 24 More knowledge per compute
  'modern', // 25 Less memory per token
  'modern', // 26 Faster generation
  'modern', // 27 Steadier training at scale
  'beyond text', // 28 Pictures as numbers
  'beyond text', // 29 Squeezing images
  'beyond text', // 30 Matching text and images
  'beyond text', // 31 Models that see
  'beyond text', // 32 Making images
  'beyond text', // 33 Making video
  'beyond text', // 34 Hearing
  'beyond text', // 35 Speaking and sound
  'beyond text', // 36 Simulating worlds
  'beyond text', // 37 Learning without labels
  'beyond text', // 38 Scenes in 3D
  'decide', // 39 Fast decisions (phase 6: decision models)
  'inside', // 40 Looking inside (phase 7)
  'modern', // 41 Where architectures are heading
  'build', // 42 Calling models (phase 8)
  'build', // 43 Retrieval and RAG
]

/**
 * The pipeline station for a curriculum step. Steps beyond the known table
 * (a future path extension, or today's still-unmigrated pack using a
 * different step numbering) fall back to the nearest table edge rather than
 * throwing; negative steps clamp to the first station.
 */
export function stationForStep(step: number): PipelineStation {
  if (step <= 0) return stepStationTable[0]
  return stepStationTable[step] ?? stepStationTable[stepStationTable.length - 1] ?? stepStationTable[0]
}

export function stationIndex(station: PipelineStation): number {
  return pipelineStations.indexOf(station)
}
