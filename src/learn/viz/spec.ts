import { isStringArray, isFiniteNumber } from '../../domain/unknownText.ts'
/**
 * Visualization spec contract (Learn module design doc §3).
 *
 * Pure TypeScript, no React/DOM imports: this file is consumed both by the
 * React viz primitives and by the (Node, type-stripped) pack build script,
 * which calls `validateVizSpec` while building `packs/ai/content/`.
 *
 * A spec is either `{ primitive, params }` for one of the six built-in
 * primitives, or `{ bespoke, params? }` for one of the four bespoke
 * component ids named in the design doc. Anything else is invalid.
 */

type Control = 'temperature' | 'topk' | 'topp'

/** Parses a `"snapshot:<id>[:<selector>]"` source string. Returns `null` if `source` doesn't start with `"snapshot:"`. */
export function parseSnapshotSource(source: string): { id: string; selector?: string } | null {
  if (!source.startsWith('snapshot:')) return null
  const rest = source.slice('snapshot:'.length)
  const i = rest.indexOf(':')
  return i === -1 ? { id: rest } : { id: rest.slice(0, i), selector: rest.slice(i + 1) }
}

export interface DistributionVizParams {
  /** Required unless `source` is given — a snapshot-sourced distribution gets its labels from the resolved data. */
  labels?: string[]
  logits?: number[]
  probs?: number[]
  /** `"snapshot:next-token:<promptIndex>"` — an alternative to `labels`+`logits`/`probs`. */
  source?: string
  controls?: Control[]
  /** Index (or indices) into `labels` to draw attention to, e.g. the sampled token. */
  highlight?: number | number[]
}

/**
 * `snapshot:attention:<layer>:<head>` | `snapshot:positions` (v8, §10.3). The
 * v7 kernel sources (`model:…`) are gone: no bundled pack used them (PROD-2).
 */
type MatrixSource = string

export interface MatrixVizParams {
  data?: number[][]
  source?: MatrixSource
  rowLabels?: string[]
  colLabels?: string[]
  mask?: 'causal'
  diverging?: boolean
  caption?: string
  /** PLAN.md §21: cells marked hidden (e.g. masked patches), as [row, col] pairs; they keep their value. */
  hidden?: [number, number][]
  /** PLAN.md §21: print each cell's value in it, not only on hover (for small grids whose numbers matter). */
  showValues?: boolean
}

type ShapeOp = 'matmul' | 'broadcast' | 'view' | 'transpose' | 'reduce' | 'index'

interface ShapeTensor {
  name: string
  shape: (number | string)[]
  /** Per-dim semantic label (e.g. "B", "T", "C"); matching labels across tensors are highlighted with the same color. */
  dims?: string[]
}

export interface ShapeVizParams {
  tensors: ShapeTensor[]
  op?: ShapeOp
  opParams?: Record<string, unknown>
}

const LINE_FUNCTIONS = [
  'exp',
  'log',
  'sigmoid',
  'gelu',
  'relu',
  'tanh',
  'normal-pdf',
  'lr-cosine-warmup',
  'x2',
] as const

export type LineFn = (typeof LINE_FUNCTIONS)[number]

interface LineSeries {
  label: string
  x: number[]
  y: number[]
  /** PLAN.md §21: palette slot; series sharing it (and their label) draw as one kind, listed once. */
  color?: number
}

/** PLAN.md §21: a labelled dot on a line chart (e.g. mat at p = 0.66, loss 0.42). */
interface LinePoint {
  x: number
  y: number
  label?: string
}

/** PLAN.md §21: an arrow from one point to another (a vector, a feature direction, a nudge). */
interface LineArrow {
  from: [number, number]
  to: [number, number]
  label?: string
  dashed?: boolean
}

export interface LineVizParams {
  fn?: LineFn
  series?: LineSeries[]
  /** Labelled dots drawn over the series (PLAN.md §21). */
  points?: LinePoint[]
  /** Bar groups (PLAN.md §21): one bar per x in each group, groups side by side, drawn from 0 up. */
  bars?: LineSeries[]
  /** Arrows drawn over the series (PLAN.md §21). */
  arrows?: LineArrow[]
  /** Axis names, e.g. `{ x: "p", y: "loss" }`; each axis also shows its end values when named. */
  axes?: { x?: string; y?: string }
  /** One unit is the same length on both axes, so angles between arrows are true. */
  equalAspect?: boolean
  /** By default the y axis always includes 0; `false` fits it to the data (e.g. losses between 1.9 and 3.5). */
  yFromZero?: boolean
  xRange?: [number, number]
  /** Extra numeric params passed to `fn` (e.g. `{ std: 2 }` for normal-pdf), and/or names of sliders to expose. */
  controls?: string[]
  fnParams?: Record<string, number>
}

interface GraphNode {
  id: string
  label: string
  value?: number
  grad?: number
}

interface GraphEdge {
  from: string
  to: string
  op?: string
  /** PLAN.md §21: a loop back to an earlier node (e.g. "append, repeat"): drawn as a curve under the graph and ignored for layout. */
  back?: boolean
}

export interface GraphVizParams {
  nodes: GraphNode[]
  edges: GraphEdge[]
  stepper?: 'forward' | 'backward'
}

const TOKENS_MODES = ['bytes', 'bpe', 'batch', 'generate'] as const
type TokensMode = (typeof TOKENS_MODES)[number]

export interface TokensVizParams {
  text?: string
  mode: TokensMode
  tokens?: string[]
  blockSize?: number
  batchSize?: number
}

export const BESPOKE_IDS = [
  'bpe-stepper',
  'attention-explorer',
  'backprop-stepper',
  'kv-cache',
  'dot-arrows',
  'descent-bowl',
  'optimizer-race',
  'rotating-vector',
  'moe-router',
  'latent-cache',
  'speculative-draft',
  'token-map',
  'logit-lens',
  // v9 "Beyond text" trail (PLAN.md §15.4)
  'patch-grid',
  'codebook',
  'similarity-grid',
  'denoise-2d',
  'spectrogram-builder',
  'spacetime-patches',
  'gridworld',
] as const
type BespokeId = (typeof BESPOKE_IDS)[number]

export interface BpeStepperParams {
  text: string
  /** Caps the number of merges computed; default runs until no pair repeats. */
  merges?: number
  /** PLAN.md §21: split into GPT-2's word-like chunks first; merges never cross a chunk. */
  chunks?: boolean
}

export interface AttentionExplorerParams {
  /** 0..3 — the bundled model has 4 layers. */
  layer?: number
  /** 0..3 — the bundled model has 4 heads per layer. */
  head?: number
  text?: string
}

const BACKPROP_EXPRESSIONS = ['a*b+c', 'tanh(a*b+c)', '(a+b)*(a-b)'] as const
export type BackpropExpression = (typeof BACKPROP_EXPRESSIONS)[number]

export interface BackpropStepperParams {
  expression?: BackpropExpression
  values?: Record<string, number>
}

export interface KvCacheParams {
  tokens?: string[]
  nHead?: number
  headDim?: number
}

export interface DotArrowsParams {
  /** Initial [x, y] for arrow A and B — the learner drags them from there. */
  a?: [number, number]
  b?: [number, number]
  /** PLAN.md §21: draw B's shadow on A's line (the projection), red when it points backwards. */
  showProjection?: boolean
}

export interface DescentBowlParams {
  /** Initial ball position on `loss(x) = x^2`. */
  start?: number
  /** Initial step size (learning rate) shown on the slider. */
  stepSize?: number
}

export interface OptimizerRaceParams {
  /** Initial start point [x, y] on the elongated valley. */
  start?: [number, number]
}

export interface RotatingVectorParams {
  /** Radians of rotation per position unit. */
  frequency?: number
  /** Fixed position offset between the two compared vectors (the relative-position property holds for any offset). */
  offset?: number
  /** Slider maximum for the position control. */
  maxPosition?: number
}

export interface MoeRouterParams {
  /** Initial top-k, 1..3. */
  topK?: number
  nTokens?: number
  nExperts?: number
}

export interface LatentCacheParams {
  /** Initial sequence length shown on the slider. */
  seqLen?: number
  /** Slider maximum. */
  maxSeqLen?: number
  nHead?: number
  headDim?: number
  latentDim?: number
}

export interface SpeculativeDraftParams {
  /** Draft length, 1..8. */
  k?: number
  /** Probability the big model accepts each drafted token, 0..1. */
  acceptanceRate?: number
}

export interface TokenMapParams {
  /** Initial toggle state. */
  trained?: boolean
}

export type LogitLensParams = Record<string, never>

export interface PatchGridParams {
  /** Image side in pixels, 4..16. */
  size?: number
  /** Initial patch size; must divide `size`. */
  patch?: number
}

const CODEBOOK_MODES = ['nearest', 'residual'] as const
type CodebookMode = (typeof CODEBOOK_MODES)[number]

export interface CodebookParams {
  /** `nearest`: snap a 2-D latent to the closest entry (image tokens). `residual`: stack 1-D levels (audio codecs). */
  mode?: CodebookMode
  /** `nearest` only: the 2-D codebook entries, 2..8 of them. */
  entries?: [number, number][]
  /** `nearest` only: the initial latent. */
  latent?: [number, number]
  /** `residual` only: the initial number to quantize. */
  value?: number
}

export interface SimilarityGridParams {
  /** One label per image; captions pair up by index. 2..4 pairs. */
  images?: string[]
  captions?: string[]
}

export interface Denoise2dParams {
  /** Show the guidance-scale slider and the caption ("bottom row"). */
  guidance?: boolean
  /** Initial guidance scale, 0..8. */
  scale?: number
  /** Number of samples, 4..64. */
  nSamples?: number
  /** PLAN.md §21: draw the denoiser's pull as a grid of arrows at the current noise size (a vector field). */
  field?: boolean
}

export interface SpectrogramBuilderParams {
  /** Cycles per frame of the first note and of the second, 0..8. */
  k1?: number
  k2?: number
  /** PLAN.md §21: show frame 1 times a test wave, sample by sample, and the sum — matched products pile up, others cancel. */
  showProducts?: boolean
}

export interface SpacetimePatchesParams {
  /** Initial frames per box; must divide 8. */
  framesPerBox?: number
  /** Initial patch width; must divide 8. */
  patch?: number
}

const GRIDWORLD_MODES = ['imagine', 'frames'] as const
type GridworldMode = (typeof GRIDWORLD_MODES)[number]

export interface GridworldParams {
  /** `imagine`: probabilities of where you might be. `frames`: the generated game, frame by frame. */
  mode?: GridworldMode
  /** A cell whose floor is slippery: one recorded "right" from it failed. 0..4. */
  slipAt?: number
  /** Starting cell, 0..4. */
  start?: number
}

export type VizSpec =
  | { primitive: 'distribution'; params: DistributionVizParams }
  | { primitive: 'matrix'; params: MatrixVizParams }
  | { primitive: 'shape'; params: ShapeVizParams }
  | { primitive: 'line'; params: LineVizParams }
  | { primitive: 'graph'; params: GraphVizParams }
  | { primitive: 'tokens'; params: TokensVizParams }
  | { bespoke: BespokeId; params?: Record<string, unknown> }

export const PRIMITIVES = ['distribution', 'matrix', 'shape', 'line', 'graph', 'tokens'] as const
type Primitive = (typeof PRIMITIVES)[number]

const SHAPE_OPS: readonly ShapeOp[] = ['matmul', 'broadcast', 'view', 'transpose', 'reduce', 'index']
const CONTROLS: readonly Control[] = ['temperature', 'topk', 'topp']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v))
}

/**
 * Validates a `VizSpec`-shaped value and returns a list of human-readable
 * error strings. An empty array means the spec is valid. Never throws.
 */
/** PLAN.md §21: one labelled alternative of a visual; its params are merged over the base params. */
export interface VizVariant {
  label: string
  params: Record<string, unknown>
}

/** The spec a variant shows: the base spec with the variant's params merged in, and no `variants`. */
export function specForVariant(spec: Record<string, unknown>, variant: VizVariant): Record<string, unknown> {
  const { variants: _variants, ...base } = spec
  void _variants
  const params = isPlainObject(base.params) ? base.params : {}
  return { ...base, params: { ...params, ...variant.params } }
}

export function validateVizSpec(spec: unknown): string[] {
  if (isPlainObject(spec) && 'variants' in spec) {
    const variants = spec.variants
    if (!Array.isArray(variants) || variants.length < 2) return ['viz.variants must list at least 2 { label, params } alternatives']
    const errors: string[] = []
    variants.forEach((variant, i) => {
      if (!isPlainObject(variant) || typeof variant.label !== 'string' || !variant.label.trim() || !isPlainObject(variant.params)) {
        errors.push(`viz.variants[${i}] needs a label and a params table`)
        return
      }
      for (const error of validateVizSpec(specForVariant(spec, variant as unknown as VizVariant))) errors.push(`viz.variants[${i}] (${variant.label}): ${error}`)
    })
    return errors
  }
  const errors: string[] = []

  if (!isPlainObject(spec)) {
    return ['viz spec must be an object']
  }

  const hasPrimitive = 'primitive' in spec
  const hasBespoke = 'bespoke' in spec

  if (hasPrimitive === hasBespoke) {
    return ['viz spec must have exactly one of "primitive" or "bespoke"']
  }

  if (hasBespoke) {
    const bespoke = spec.bespoke
    if (typeof bespoke !== 'string' || !(BESPOKE_IDS as readonly string[]).includes(bespoke)) {
      errors.push(
        `unknown bespoke id "${String(bespoke)}" (expected one of ${BESPOKE_IDS.join(', ')})`,
      )
      return errors
    }
    if ('params' in spec && spec.params !== undefined && !isPlainObject(spec.params)) {
      errors.push('bespoke.params must be an object when present')
      return errors
    }
    const bespokeParams = (spec.params as Record<string, unknown> | undefined) ?? {}
    switch (bespoke as BespokeId) {
      case 'bpe-stepper':
        validateBpeStepper(bespokeParams, errors)
        break
      case 'attention-explorer':
        validateAttentionExplorer(bespokeParams, errors)
        break
      case 'backprop-stepper':
        validateBackpropStepper(bespokeParams, errors)
        break
      case 'kv-cache':
        validateKvCache(bespokeParams, errors)
        break
      case 'dot-arrows':
        validateDotArrows(bespokeParams, errors)
        break
      case 'descent-bowl':
        validateDescentBowl(bespokeParams, errors)
        break
      case 'optimizer-race':
        validateOptimizerRace(bespokeParams, errors)
        break
      case 'rotating-vector':
        validateRotatingVector(bespokeParams, errors)
        break
      case 'moe-router':
        validateMoeRouter(bespokeParams, errors)
        break
      case 'latent-cache':
        validateLatentCache(bespokeParams, errors)
        break
      case 'speculative-draft':
        validateSpeculativeDraft(bespokeParams, errors)
        break
      case 'token-map':
        validateTokenMap(bespokeParams, errors)
        break
      case 'logit-lens':
        // no params
        break
      case 'patch-grid':
        validatePatchGrid(bespokeParams, errors)
        break
      case 'codebook':
        validateCodebook(bespokeParams, errors)
        break
      case 'similarity-grid':
        validateSimilarityGrid(bespokeParams, errors)
        break
      case 'denoise-2d':
        validateDenoise2d(bespokeParams, errors)
        break
      case 'spectrogram-builder':
        validateSpectrogramBuilder(bespokeParams, errors)
        break
      case 'spacetime-patches':
        validateSpacetimePatches(bespokeParams, errors)
        break
      case 'gridworld':
        validateGridworld(bespokeParams, errors)
        break
    }
    return errors
  }

  const primitive = spec.primitive
  if (typeof primitive !== 'string' || !(PRIMITIVES as readonly string[]).includes(primitive)) {
    return [`unknown primitive "${String(primitive)}" (expected one of ${PRIMITIVES.join(', ')})`]
  }

  const params = spec.params
  if (!isPlainObject(params)) {
    return [`${primitive}.params is required and must be an object`]
  }

  switch (primitive as Primitive) {
    case 'distribution':
      validateDistribution(params, errors)
      break
    case 'matrix':
      validateMatrix(params, errors)
      break
    case 'shape':
      validateShape(params, errors)
      break
    case 'line':
      validateLine(params, errors)
      break
    case 'graph':
      validateGraph(params, errors)
      break
    case 'tokens':
      validateTokens(params, errors)
      break
  }

  return errors
}

const NEXT_TOKEN_SELECTOR_RE = /^\d+$/

function validateDistribution(params: Record<string, unknown>, errors: string[]): void {
  const { labels, logits, probs, source, controls, highlight } = params

  const hasSource = source !== undefined
  const hasLabels = labels !== undefined

  if (hasLabels && (!isStringArray(labels) || labels.length === 0)) {
    errors.push('distribution.params.labels must be a non-empty string array when present')
  }

  if (hasSource) {
    if (typeof source !== 'string') {
      errors.push('distribution.params.source must be a string')
    } else {
      const parsed = parseSnapshotSource(source)
      if (!parsed || parsed.id !== 'next-token') {
        errors.push(`distribution.params.source: unknown source "${source}" (expected "snapshot:next-token:<promptIndex>")`)
      } else if (parsed.selector !== undefined && !NEXT_TOKEN_SELECTOR_RE.test(parsed.selector)) {
        errors.push('distribution.params.source: the "snapshot:next-token" selector must be a non-negative integer prompt index')
      }
    }
  } else if (!hasLabels) {
    errors.push('distribution.params.labels is required and must be a non-empty string array')
    return
  }

  const labelsLength = isStringArray(labels) ? labels.length : undefined

  const hasLogits = logits !== undefined
  const hasProbs = probs !== undefined
  if (!hasSource && !hasLogits && !hasProbs) {
    errors.push('distribution.params: one of "logits", "probs" or "source" is required')
  } else {
    if (hasLogits) {
      if (!isNumberArray(logits)) {
        errors.push('distribution.params.logits must be a number array')
      } else if (labelsLength !== undefined && logits.length !== labelsLength) {
        errors.push(
          `distribution.params.logits length (${logits.length}) does not match labels length (${labelsLength})`,
        )
      }
    }
    if (hasProbs) {
      if (!isNumberArray(probs)) {
        errors.push('distribution.params.probs must be a number array')
      } else if (labelsLength !== undefined && probs.length !== labelsLength) {
        errors.push(
          `distribution.params.probs length (${probs.length}) does not match labels length (${labelsLength})`,
        )
      }
    }
  }

  if (controls !== undefined) {
    if (!Array.isArray(controls)) {
      errors.push('distribution.params.controls must be an array')
    } else {
      controls.forEach((c, i) => {
        if (!CONTROLS.includes(c as Control)) {
          errors.push(`distribution.params.controls[${i}]: unknown control "${String(c)}"`)
        }
      })
    }
  }

  if (highlight !== undefined && labelsLength !== undefined) {
    const indices = Array.isArray(highlight) ? highlight : [highlight]
    indices.forEach((idx) => {
      if (typeof idx !== 'number' || idx < 0 || idx >= labelsLength) {
        errors.push(`distribution.params.highlight: index ${String(idx)} is out of range`)
      }
    })
  }
}

/** Snapshot ids usable as a `matrix.source` — see the selector grammar on `SNAPSHOT_IDS`. */
const SNAPSHOT_MATRIX_IDS: readonly string[] = ['attention', 'positions']
const LAYER_HEAD_SELECTOR_RE = /^\d+:\d+$/

function validateMatrix(params: Record<string, unknown>, errors: string[]): void {
  const { data, source, rowLabels, colLabels, mask, diverging, caption, hidden, showValues } = params
  if (showValues !== undefined && typeof showValues !== 'boolean') errors.push('matrix.params.showValues must be a boolean')
  if (hidden !== undefined && (!Array.isArray(hidden) || hidden.some((cell) => !isNumberArray(cell) || cell.length !== 2))) {
    errors.push('matrix.params.hidden must be an array of [row, col] pairs')
  }

  const hasData = data !== undefined
  const hasSource = source !== undefined
  if (!hasData && !hasSource) {
    errors.push('matrix.params: one of "data" or "source" is required')
  }

  let rows = 0
  let cols = 0
  if (hasData) {
    if (!Array.isArray(data) || data.length === 0 || !data.every((row) => isNumberArray(row))) {
      errors.push('matrix.params.data must be a non-empty array of number arrays')
    } else {
      rows = data.length
      cols = data[0]?.length ?? 0
      if (!data.every((row) => row.length === cols)) {
        errors.push('matrix.params.data rows must all have the same length')
      }
    }
  }

  if (hasSource) {
    if (typeof source !== 'string') {
      errors.push('matrix.params.source must be a string')
    } else if (source.startsWith('snapshot:')) {
      const parsed = parseSnapshotSource(source)!
      if (!SNAPSHOT_MATRIX_IDS.includes(parsed.id)) {
        errors.push(
          `matrix.params.source: unknown snapshot id in "${source}" (expected "snapshot:attention:<layer>:<head>" or "snapshot:positions")`,
        )
      } else if (parsed.id === 'attention' && !LAYER_HEAD_SELECTOR_RE.test(parsed.selector ?? '')) {
        errors.push('matrix.params.source: "snapshot:attention" requires a "<layer>:<head>" selector, e.g. "snapshot:attention:0:1"')
      } else if (parsed.id === 'positions' && parsed.selector !== undefined) {
        errors.push('matrix.params.source: "snapshot:positions" takes no selector')
      }
    } else {
      errors.push(`matrix.params.source: unknown source "${source}" (expected "snapshot:<id>[:<selector>]")`)
    }
  }

  if (rowLabels !== undefined) {
    if (!isStringArray(rowLabels)) {
      errors.push('matrix.params.rowLabels must be a string array')
    } else if (hasData && rows > 0 && rowLabels.length !== rows) {
      errors.push(`matrix.params.rowLabels length (${rowLabels.length}) does not match data row count (${rows})`)
    }
  }

  if (colLabels !== undefined) {
    if (!isStringArray(colLabels)) {
      errors.push('matrix.params.colLabels must be a string array')
    } else if (hasData && cols > 0 && colLabels.length !== cols) {
      errors.push(`matrix.params.colLabels length (${colLabels.length}) does not match data col count (${cols})`)
    }
  }

  if (mask !== undefined && mask !== 'causal') {
    errors.push(`matrix.params.mask: unknown mask ${JSON.stringify(mask)} (expected "causal")`)
  }

  if (diverging !== undefined && typeof diverging !== 'boolean') {
    errors.push('matrix.params.diverging must be a boolean')
  }

  if (caption !== undefined && typeof caption !== 'string') {
    errors.push('matrix.params.caption must be a string')
  }
}

function validateShape(params: Record<string, unknown>, errors: string[]): void {
  const { tensors, op, opParams } = params

  if (!Array.isArray(tensors) || tensors.length === 0) {
    errors.push('shape.params.tensors is required and must be a non-empty array')
  } else {
    tensors.forEach((t, i) => {
      if (!isPlainObject(t)) {
        errors.push(`shape.params.tensors[${i}] must be an object`)
        return
      }
      if (typeof t.name !== 'string' || t.name.length === 0) {
        errors.push(`shape.params.tensors[${i}].name is required and must be a non-empty string`)
      }
      if (
        !Array.isArray(t.shape) ||
        t.shape.length === 0 ||
        !t.shape.every((d) => typeof d === 'number' || typeof d === 'string')
      ) {
        errors.push(`shape.params.tensors[${i}].shape is required and must be a non-empty (number|string) array`)
      }
      if (t.dims !== undefined) {
        if (!isStringArray(t.dims)) {
          errors.push(`shape.params.tensors[${i}].dims must be a string array`)
        } else if (Array.isArray(t.shape) && t.dims.length !== t.shape.length) {
          errors.push(`shape.params.tensors[${i}].dims length does not match shape length`)
        }
      }
    })
  }

  if (op !== undefined && !SHAPE_OPS.includes(op as ShapeOp)) {
    errors.push(`shape.params.op: unknown op ${JSON.stringify(op)} (expected one of ${SHAPE_OPS.join(', ')})`)
  }

  if (opParams !== undefined && !isPlainObject(opParams)) {
    errors.push('shape.params.opParams must be an object')
  }
}

function validateLine(params: Record<string, unknown>, errors: string[]): void {
  const { fn, series, xRange, controls, fnParams, points, arrows, axes, equalAspect } = params

  const hasFn = fn !== undefined
  const hasSeries = series !== undefined
  const { bars } = params
  if (!hasFn && !hasSeries && points === undefined && arrows === undefined && bars === undefined) {
    errors.push('line.params: one of "fn", "series", "points", "arrows" or "bars" is required')
  }
  if (bars !== undefined) {
    if (!Array.isArray(bars) || bars.length === 0) errors.push('line.params.bars must be a non-empty array')
    else bars.forEach((group, i) => {
      if (!isPlainObject(group) || typeof group.label !== 'string' || !isNumberArray(group.x) || !isNumberArray(group.y) || group.x.length !== group.y.length || group.x.length === 0) {
        errors.push(`line.params.bars[${i}] needs a label and equal-length, non-empty x and y number arrays`)
      }
    })
  }
  if (points !== undefined) {
    if (!Array.isArray(points) || points.length === 0) errors.push('line.params.points must be a non-empty array')
    else points.forEach((pt, i) => {
      if (!isPlainObject(pt) || typeof pt.x !== 'number' || typeof pt.y !== 'number') errors.push(`line.params.points[${i}] needs numeric x and y`)
      else if (pt.label !== undefined && typeof pt.label !== 'string') errors.push(`line.params.points[${i}].label must be a string`)
    })
  }
  if (arrows !== undefined) {
    if (!Array.isArray(arrows) || arrows.length === 0) errors.push('line.params.arrows must be a non-empty array')
    else arrows.forEach((arrow, i) => {
      const pair = (v: unknown) => isNumberArray(v) && v.length === 2
      if (!isPlainObject(arrow) || !pair(arrow.from) || !pair(arrow.to)) errors.push(`line.params.arrows[${i}] needs from and to as [x, y] pairs`)
      else if (arrow.label !== undefined && typeof arrow.label !== 'string') errors.push(`line.params.arrows[${i}].label must be a string`)
    })
  }
  if (axes !== undefined && (!isPlainObject(axes) || Object.values(axes).some((v) => typeof v !== 'string'))) {
    errors.push('line.params.axes must be { x?: string, y?: string }')
  }
  if (equalAspect !== undefined && typeof equalAspect !== 'boolean') errors.push('line.params.equalAspect must be a boolean')
  if (params.yFromZero !== undefined && typeof params.yFromZero !== 'boolean') errors.push('line.params.yFromZero must be a boolean')

  if (hasFn && !(LINE_FUNCTIONS as readonly string[]).includes(fn as string)) {
    errors.push(`line.params.fn: unknown fn ${JSON.stringify(fn)} (expected one of ${LINE_FUNCTIONS.join(', ')})`)
  }

  if (hasSeries) {
    if (!Array.isArray(series) || series.length === 0) {
      errors.push('line.params.series must be a non-empty array')
    } else {
      series.forEach((s, i) => {
        if (!isPlainObject(s) || typeof s.label !== 'string') {
          errors.push(`line.params.series[${i}].label is required and must be a string`)
        }
        if (!isPlainObject(s) || !isNumberArray(s.x) || !isNumberArray(s.y) || s.x.length === 0) {
          errors.push(`line.params.series[${i}]: x and y must be non-empty number arrays`)
        } else if (s.x.length !== s.y.length) {
          errors.push(`line.params.series[${i}]: x and y must have equal length`)
        }
      })
    }
  }

  if (xRange !== undefined) {
    if (!isNumberArray(xRange) || xRange.length !== 2 || (xRange[0] ?? 0) >= (xRange[1] ?? 0)) {
      errors.push('line.params.xRange must be a [min, max] number pair with min < max')
    }
  }

  if (controls !== undefined && !isStringArray(controls)) {
    errors.push('line.params.controls must be a string array')
  }

  if (fnParams !== undefined && !isPlainObject(fnParams)) {
    errors.push('line.params.fnParams must be an object')
  }
}

function validateGraph(params: Record<string, unknown>, errors: string[]): void {
  const { nodes, edges, stepper } = params

  const ids = new Set<string>()
  if (!Array.isArray(nodes) || nodes.length === 0) {
    errors.push('graph.params.nodes is required and must be a non-empty array')
  } else {
    nodes.forEach((n, i) => {
      if (!isPlainObject(n) || typeof n.id !== 'string' || n.id.length === 0) {
        errors.push(`graph.params.nodes[${i}].id is required and must be a non-empty string`)
        return
      }
      if (ids.has(n.id)) {
        errors.push(`graph.params.nodes: duplicate node id "${n.id}"`)
      }
      ids.add(n.id)
      if (typeof n.label !== 'string') {
        errors.push(`graph.params.nodes[${i}].label is required and must be a string`)
      }
    })
  }

  if (!Array.isArray(edges) || edges.length === 0) {
    errors.push('graph.params.edges is required and must be a non-empty array')
  } else {
    edges.forEach((e, i) => {
      if (!isPlainObject(e) || typeof e.from !== 'string' || typeof e.to !== 'string') {
        errors.push(`graph.params.edges[${i}] must have "from" and "to" string fields`)
        return
      }
      if (!ids.has(e.from)) {
        errors.push(`graph.params.edges[${i}]: unknown node id "${e.from}" in "from"`)
      }
      if (!ids.has(e.to)) {
        errors.push(`graph.params.edges[${i}]: unknown node id "${e.to}" in "to"`)
      }
    })
  }

  if (stepper !== undefined && stepper !== 'forward' && stepper !== 'backward') {
    errors.push(`graph.params.stepper: unknown value ${JSON.stringify(stepper)} (expected "forward" or "backward")`)
  }
}

function validateTokens(params: Record<string, unknown>, errors: string[]): void {
  const { text, mode, tokens, blockSize, batchSize } = params

  if (typeof mode !== 'string' || !(TOKENS_MODES as readonly string[]).includes(mode)) {
    errors.push(`tokens.params.mode is required and must be one of ${TOKENS_MODES.join(', ')}`)
    return
  }

  if (text !== undefined && typeof text !== 'string') {
    errors.push('tokens.params.text must be a string')
  }
  if (tokens !== undefined && !isStringArray(tokens)) {
    errors.push('tokens.params.tokens must be a string array')
  }

  if ((mode === 'bytes' || mode === 'bpe' || mode === 'generate') && text === undefined && tokens === undefined) {
    errors.push(`tokens.params: mode "${mode}" requires "text" or "tokens"`)
  }

  if (mode === 'batch') {
    if (text === undefined && tokens === undefined) {
      errors.push('tokens.params: mode "batch" requires "text" or "tokens"')
    }
    if (typeof blockSize !== 'number' || blockSize <= 0) {
      errors.push('tokens.params.blockSize is required for mode "batch" and must be a positive number')
    }
    if (typeof batchSize !== 'number' || batchSize <= 0) {
      errors.push('tokens.params.batchSize is required for mode "batch" and must be a positive number')
    }
  }
}

function validateBpeStepper(params: Record<string, unknown>, errors: string[]): void {
  const { text, merges, chunks } = params
  if (chunks !== undefined && typeof chunks !== 'boolean') errors.push('bpe-stepper.params.chunks must be a boolean')
  if (typeof text !== 'string' || text.length === 0) {
    errors.push('bpe-stepper.params.text is required and must be a non-empty string')
  }
  if (merges !== undefined && (typeof merges !== 'number' || merges < 0 || !Number.isFinite(merges))) {
    errors.push('bpe-stepper.params.merges must be a non-negative number')
  }
}

function validateAttentionExplorer(params: Record<string, unknown>, errors: string[]): void {
  const { layer, head, text } = params
  if (layer !== undefined && (typeof layer !== 'number' || layer < 0 || layer > 3 || !Number.isInteger(layer))) {
    errors.push('attention-explorer.params.layer must be an integer in 0..3')
  }
  if (head !== undefined && (typeof head !== 'number' || head < 0 || head > 3 || !Number.isInteger(head))) {
    errors.push('attention-explorer.params.head must be an integer in 0..3')
  }
  if (text !== undefined && typeof text !== 'string') {
    errors.push('attention-explorer.params.text must be a string')
  }
}

const BACKPROP_EXPRESSION_VALUES: readonly BackpropExpression[] = BACKPROP_EXPRESSIONS

function validateBackpropStepper(params: Record<string, unknown>, errors: string[]): void {
  const { expression, values } = params
  if (expression !== undefined && !BACKPROP_EXPRESSION_VALUES.includes(expression as BackpropExpression)) {
    errors.push(
      `backprop-stepper.params.expression: unknown expression ${JSON.stringify(expression)} (expected one of ${BACKPROP_EXPRESSIONS.join(', ')})`,
    )
  }
  if (values !== undefined) {
    if (!isPlainObject(values)) {
      errors.push('backprop-stepper.params.values must be an object')
    } else if (!Object.values(values).every((v) => typeof v === 'number' && Number.isFinite(v))) {
      errors.push('backprop-stepper.params.values must map names to finite numbers')
    }
  }
}

function validateKvCache(params: Record<string, unknown>, errors: string[]): void {
  const { tokens, nHead, headDim } = params
  if (tokens !== undefined && (!isStringArray(tokens) || tokens.length === 0)) {
    errors.push('kv-cache.params.tokens must be a non-empty string array')
  }
  if (nHead !== undefined && (typeof nHead !== 'number' || nHead <= 0 || !Number.isInteger(nHead))) {
    errors.push('kv-cache.params.nHead must be a positive integer')
  }
  if (headDim !== undefined && (typeof headDim !== 'number' || headDim <= 0 || !Number.isInteger(headDim))) {
    errors.push('kv-cache.params.headDim must be a positive integer')
  }
}

function isFiniteVec2Tuple(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
}

function validateDotArrows(params: Record<string, unknown>, errors: string[]): void {
  const { a, b, showProjection } = params
  if (showProjection !== undefined && typeof showProjection !== 'boolean') errors.push('dot-arrows.params.showProjection must be a boolean')
  if (a !== undefined && !isFiniteVec2Tuple(a)) {
    errors.push('dot-arrows.params.a must be a [x, y] number pair')
  }
  if (b !== undefined && !isFiniteVec2Tuple(b)) {
    errors.push('dot-arrows.params.b must be a [x, y] number pair')
  }
}

function validateDescentBowl(params: Record<string, unknown>, errors: string[]): void {
  const { start, stepSize } = params
  if (start !== undefined && (typeof start !== 'number' || !Number.isFinite(start))) {
    errors.push('descent-bowl.params.start must be a finite number')
  }
  if (stepSize !== undefined && (typeof stepSize !== 'number' || !Number.isFinite(stepSize) || stepSize < 0)) {
    errors.push('descent-bowl.params.stepSize must be a non-negative finite number')
  }
}

function validateOptimizerRace(params: Record<string, unknown>, errors: string[]): void {
  const { start } = params
  if (start !== undefined && !isFiniteVec2Tuple(start)) {
    errors.push('optimizer-race.params.start must be a [x, y] number pair')
  }
}

function validateRotatingVector(params: Record<string, unknown>, errors: string[]): void {
  const { frequency, offset, maxPosition } = params
  if (frequency !== undefined && (typeof frequency !== 'number' || !Number.isFinite(frequency))) {
    errors.push('rotating-vector.params.frequency must be a finite number')
  }
  if (offset !== undefined && (typeof offset !== 'number' || !Number.isFinite(offset))) {
    errors.push('rotating-vector.params.offset must be a finite number')
  }
  if (maxPosition !== undefined && (typeof maxPosition !== 'number' || maxPosition <= 0)) {
    errors.push('rotating-vector.params.maxPosition must be a positive number')
  }
}

function validateMoeRouter(params: Record<string, unknown>, errors: string[]): void {
  const { topK, nTokens, nExperts } = params
  if (topK !== undefined && (typeof topK !== 'number' || topK < 1 || topK > 3 || !Number.isInteger(topK))) {
    errors.push('moe-router.params.topK must be an integer in 1..3')
  }
  if (nTokens !== undefined && (typeof nTokens !== 'number' || nTokens <= 0 || !Number.isInteger(nTokens))) {
    errors.push('moe-router.params.nTokens must be a positive integer')
  }
  if (nExperts !== undefined && (typeof nExperts !== 'number' || nExperts <= 0 || !Number.isInteger(nExperts))) {
    errors.push('moe-router.params.nExperts must be a positive integer')
  }
}

function validateLatentCache(params: Record<string, unknown>, errors: string[]): void {
  const { seqLen, maxSeqLen, nHead, headDim, latentDim } = params
  const positiveInt = (v: unknown) => typeof v === 'number' && v > 0 && Number.isInteger(v)
  if (seqLen !== undefined && !positiveInt(seqLen)) {
    errors.push('latent-cache.params.seqLen must be a positive integer')
  }
  if (maxSeqLen !== undefined && !positiveInt(maxSeqLen)) {
    errors.push('latent-cache.params.maxSeqLen must be a positive integer')
  }
  if (nHead !== undefined && !positiveInt(nHead)) {
    errors.push('latent-cache.params.nHead must be a positive integer')
  }
  if (headDim !== undefined && !positiveInt(headDim)) {
    errors.push('latent-cache.params.headDim must be a positive integer')
  }
  if (latentDim !== undefined && !positiveInt(latentDim)) {
    errors.push('latent-cache.params.latentDim must be a positive integer')
  }
}

function validateSpeculativeDraft(params: Record<string, unknown>, errors: string[]): void {
  const { k, acceptanceRate } = params
  if (k !== undefined && (typeof k !== 'number' || k < 1 || k > 8 || !Number.isInteger(k))) {
    errors.push('speculative-draft.params.k must be an integer in 1..8')
  }
  if (
    acceptanceRate !== undefined &&
    (typeof acceptanceRate !== 'number' || !Number.isFinite(acceptanceRate) || acceptanceRate < 0 || acceptanceRate > 1)
  ) {
    errors.push('speculative-draft.params.acceptanceRate must be a number in 0..1')
  }
}

function validateTokenMap(params: Record<string, unknown>, errors: string[]): void {
  const { trained } = params
  if (trained !== undefined && typeof trained !== 'boolean') {
    errors.push('token-map.params.trained must be a boolean')
  }
}

function isIntIn(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function validatePatchGrid(params: Record<string, unknown>, errors: string[]): void {
  const { size, patch } = params
  if (size !== undefined && !isIntIn(size, 4, 16)) errors.push('patch-grid.params.size must be an integer in 4..16')
  if (patch !== undefined) {
    const side = isIntIn(size, 4, 16) ? (size as number) : 8
    if (!isIntIn(patch, 1, side) || side % (patch as number) !== 0) errors.push('patch-grid.params.patch must be a divisor of size')
  }
}

function validateCodebook(params: Record<string, unknown>, errors: string[]): void {
  const { mode, entries, latent, value } = params
  if (mode !== undefined && !(CODEBOOK_MODES as readonly unknown[]).includes(mode)) {
    errors.push(`codebook.params.mode must be one of ${CODEBOOK_MODES.join(', ')}`)
  }
  if (entries !== undefined && (!Array.isArray(entries) || entries.length < 2 || entries.length > 8 || !entries.every(isFiniteVec2Tuple))) {
    errors.push('codebook.params.entries must be 2..8 [x, y] number pairs')
  }
  if (latent !== undefined && !isFiniteVec2Tuple(latent)) errors.push('codebook.params.latent must be a [x, y] number pair')
  if (value !== undefined && (!isFiniteNumber(value) || Math.abs(value) > 1.5)) errors.push('codebook.params.value must be a number in -1.5..1.5')
}

function validateSimilarityGrid(params: Record<string, unknown>, errors: string[]): void {
  const { images, captions } = params
  const okList = (v: unknown) => isStringArray(v) && v.length >= 2 && v.length <= 4
  if (images !== undefined && !okList(images)) errors.push('similarity-grid.params.images must be 2..4 strings')
  if (captions !== undefined && !okList(captions)) errors.push('similarity-grid.params.captions must be 2..4 strings')
  if (isStringArray(images) && isStringArray(captions) && images.length !== captions.length) {
    errors.push('similarity-grid.params.images and captions must pair up (same length)')
  }
}

function validateDenoise2d(params: Record<string, unknown>, errors: string[]): void {
  const { guidance, scale, nSamples, field } = params
  if (guidance !== undefined && typeof guidance !== 'boolean') errors.push('denoise-2d.params.guidance must be a boolean')
  if (field !== undefined && typeof field !== 'boolean') errors.push('denoise-2d.params.field must be a boolean')
  if (scale !== undefined && (!isFiniteNumber(scale) || scale < 0 || scale > 8)) errors.push('denoise-2d.params.scale must be a number in 0..8')
  if (nSamples !== undefined && !isIntIn(nSamples, 4, 64)) errors.push('denoise-2d.params.nSamples must be an integer in 4..64')
}

function validateSpectrogramBuilder(params: Record<string, unknown>, errors: string[]): void {
  if (params.showProducts !== undefined && typeof params.showProducts !== 'boolean') errors.push('spectrogram-builder.params.showProducts must be a boolean')
  for (const key of ['k1', 'k2'] as const) {
    if (params[key] !== undefined && !isIntIn(params[key], 0, 8)) errors.push(`spectrogram-builder.params.${key} must be an integer in 0..8`)
  }
}

function validateSpacetimePatches(params: Record<string, unknown>, errors: string[]): void {
  for (const key of ['framesPerBox', 'patch'] as const) {
    const v = params[key]
    if (v !== undefined && !(isIntIn(v, 1, 8) && 8 % (v as number) === 0)) errors.push(`spacetime-patches.params.${key} must be 1, 2, 4 or 8`)
  }
}

function validateGridworld(params: Record<string, unknown>, errors: string[]): void {
  const { mode, slipAt, start } = params
  if (mode !== undefined && !(GRIDWORLD_MODES as readonly unknown[]).includes(mode)) {
    errors.push(`gridworld.params.mode must be one of ${GRIDWORLD_MODES.join(', ')}`)
  }
  if (slipAt !== undefined && !isIntIn(slipAt, 0, 4)) errors.push('gridworld.params.slipAt must be an integer in 0..4')
  if (start !== undefined && !isIntIn(start, 0, 4)) errors.push('gridworld.params.start must be an integer in 0..4')
}
