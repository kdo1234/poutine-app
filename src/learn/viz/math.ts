/**
 * Pure math helpers shared by the viz primitives. No React/DOM imports.
 */

import type { LineFn } from './spec'
import { clamp } from '../../domain/clamp'

/** A number from a numeric array or grid row; 0 for an index outside it (every caller indexes inside its bounds). */
export function numAt(values: ArrayLike<number> | undefined, index: number): number {
  return values?.[index] ?? 0
}

/** Numerically-stable softmax with an optional temperature (default 1). Divides logits by temperature before exponentiating. */
export function softmax(logits: number[], temperature = 1): number[] {
  if (logits.length === 0) return []
  const t = temperature > 0 ? temperature : 1e-6
  const scaled = logits.map((z) => z / t)
  const max = Math.max(...scaled)
  const exps = scaled.map((z) => Math.exp(z - max))
  const sum = exps.reduce((a, b) => a + b, 0)
  return exps.map((e) => e / sum)
}

/** Boolean mask: true for the indices of the `k` largest probabilities (ties keep earlier index first). `k <= 0` keeps nothing; `k >= probs.length` keeps everything. */
export function topKMask(probs: number[], k: number): boolean[] {
  const n = probs.length
  const mask = new Array<boolean>(n).fill(false)
  if (k >= n) return mask.fill(true)
  if (k <= 0) return mask

  const order = probs.map((p, i) => ({ p, i })).sort((a, b) => b.p - a.p || a.i - b.i)
  for (let j = 0; j < k; j++) {
    const ranked = order[j]
    if (ranked) mask[ranked.i] = true
  }
  return mask
}

/** Boolean mask for nucleus (top-p) sampling: keeps the smallest set of highest-probability indices whose cumulative probability is >= p. `p >= 1` keeps everything. */
export function topPMask(probs: number[], p: number): boolean[] {
  const n = probs.length
  const mask = new Array<boolean>(n).fill(false)
  if (p >= 1) return mask.fill(true)
  if (p <= 0) {
    // Keep just the single most probable token.
    const best = probs.reduce((bestI, cur, i) => (cur > numAt(probs, bestI) ? i : bestI), 0)
    mask[best] = true
    return mask
  }

  const order = probs.map((prob, i) => ({ prob, i })).sort((a, b) => b.prob - a.prob || a.i - b.i)
  let cumulative = 0
  for (const { prob, i } of order) {
    if (cumulative >= p) break
    mask[i] = true
    cumulative += prob
  }
  return mask
}

export function combineMasks(a: boolean[], b: boolean[]): boolean[] {
  return a.map((v, i) => v && (b[i] ?? false))
}

// --- Whitelisted `line` functions -----------------------------------------

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x))
}

/** GELU, tanh approximation (as used by GPT-2). */
export function gelu(x: number): number {
  const c = Math.sqrt(2 / Math.PI)
  return 0.5 * x * (1 + Math.tanh(c * (x + 0.044715 * x ** 3)))
}

export function relu(x: number): number {
  return Math.max(0, x)
}

export function normalPdf(x: number, mean = 0, std = 1): number {
  const s = std > 0 ? std : 1e-6
  const z = (x - mean) / s
  return Math.exp(-0.5 * z * z) / (s * Math.sqrt(2 * Math.PI))
}

/** Linear warmup to `maxLr` over `warmup` steps, then cosine decay to `minLr` by `totalSteps`. */
export function lrCosineWarmup(
  step: number,
  { warmup = 10, totalSteps = 100, maxLr = 1, minLr = 0 }: { warmup?: number; totalSteps?: number; maxLr?: number; minLr?: number } = {},
): number {
  if (warmup > 0 && step < warmup) {
    return maxLr * (step / warmup)
  }
  const decaySteps = Math.max(totalSteps - warmup, 1)
  const progress = clamp((step - warmup) / decaySteps, 0, 1)
  return minLr + 0.5 * (maxLr - minLr) * (1 + Math.cos(Math.PI * progress))
}

export function x2(x: number): number {
  return x * x
}

export type LineFnParams = { mean?: number; std?: number; warmup?: number; totalSteps?: number; maxLr?: number; minLr?: number }

const LINE_FN_IMPLS: Record<LineFn, (x: number, params?: LineFnParams) => number> = {
  exp: (x) => Math.exp(x),
  log: (x) => Math.log(x),
  sigmoid: (x) => sigmoid(x),
  gelu: (x) => gelu(x),
  relu: (x) => relu(x),
  tanh: (x) => Math.tanh(x),
  'normal-pdf': (x, params) => normalPdf(x, params?.mean, params?.std),
  'lr-cosine-warmup': (x, params) => lrCosineWarmup(x, params),
  x2: (x) => x2(x),
}

/** Evaluates a whitelisted `line` function over a list of x values. Throws for an unknown `fn` (callers should validate the spec first). */
export function evaluateLineFn(fn: LineFn, xs: number[], params?: LineFnParams): number[] {
  const impl = LINE_FN_IMPLS[fn]
  if (!impl) throw new Error(`unknown line fn "${fn}"`)
  return xs.map((x) => impl(x, params))
}

/** Evenly-spaced x samples over `[min, max]` inclusive. */
export function linspace(min: number, max: number, count: number): number[] {
  if (count <= 1) return [min]
  const step = (max - min) / (count - 1)
  return Array.from({ length: count }, (_, i) => min + step * i)
}

// --- 2-D vector helpers (dot-arrows, rotating-vector) ----------------------

export interface Vec2 {
  x: number
  y: number
}

export function dot2(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y
}

export function magnitude2(a: Vec2): number {
  return Math.hypot(a.x, a.y)
}

export function angleOf2(a: Vec2): number {
  return Math.atan2(a.y, a.x)
}

/** Rotates `a` counter-clockwise by `theta` radians. */
export function rotate2(a: Vec2, theta: number): Vec2 {
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c }
}

/** Angle between two vectors, in `[0, π]` radians. `0` if either has ~zero length. */
export function angleBetween2(a: Vec2, b: Vec2): number {
  const denom = magnitude2(a) * magnitude2(b)
  if (denom < 1e-9) return 0
  const cos = clamp(dot2(a, b) / denom, -1, 1)
  return Math.acos(cos)
}

export function vecFromAngle(theta: number, length = 1): Vec2 {
  return { x: Math.cos(theta) * length, y: Math.sin(theta) * length }
}
