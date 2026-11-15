/**
 * Pure math behind the "Beyond text" trail visuals (PLAN.md §14.1 / §15.4). Each function mirrors
 * its counterpart in `python/learn/multimodal.py`, so a visual and the page's notebook show the
 * same numbers. No I/O, no randomness except the shared seeded generator.
 */

import { seededRandom } from '../../domain/seededRandom.ts'
import { numAt } from './math'

export type Vec2 = [number, number]

// ───────────────────────── seeded noise ─────────────────────────

/** Standard normal samples (Box–Muller) from a seeded generator. */
export function seededNormals(count: number, seed: number): number[] {
  const rand = seededRandom(seed).next
  const out: number[] = []
  while (out.length < count) {
    const u = Math.max(rand(), 1e-12)
    const v = rand()
    const r = Math.sqrt(-2 * Math.log(u))
    out.push(r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v))
  }
  return out.slice(0, count)
}

function softmax(values: readonly number[]): number[] {
  const max = Math.max(...values)
  const exps = values.map((v) => Math.exp(v - max))
  const total = exps.reduce((a, b) => a + b, 0)
  return exps.map((e) => e / total)
}

// ───────────────────────── patches ─────────────────────────

/** The divisors of n, ascending: the patch sizes that tile an n-wide image exactly. */
export function divisors(n: number): number[] {
  const out: number[] = []
  for (let d = 1; d <= n; d++) if (n % d === 0) out.push(d)
  return out
}

/** Tokens and numbers-per-token for an H × W colour image cut into P × P patches (`patchify`). */
export function patchCounts(height: number, width: number, patch: number): { tokens: number; numbersPerToken: number } {
  return { tokens: (height / patch) * (width / patch), numbersPerToken: patch * patch * 3 }
}

/** Tokens for a (T, H, W, 3) video in boxes pt frames deep and P × P wide (`patchify_video`). */
export function spacetimeCounts(
  frames: number,
  height: number,
  width: number,
  framesPerBox: number,
  patch: number,
): { tokens: number; numbersPerToken: number } {
  return {
    tokens: (frames / framesPerBox) * (height / patch) * (width / patch),
    numbersPerToken: framesPerBox * patch * patch * 3,
  }
}

// ───────────────────────── vector quantization ─────────────────────────

function squaredDistance(a: readonly number[], b: readonly number[]): number {
  return a.reduce((sum, v, i) => sum + (v - numAt(b, i)) ** 2, 0)
}

/** The nearest codebook entry (`quantize`): its id, every squared distance, and the entry itself. */
export function nearestEntry(z: readonly number[], codebook: readonly (readonly number[])[]): { id: number; distances: number[] } {
  const distances = codebook.map((entry) => squaredDistance(z, entry))
  let id = 0
  for (let i = 1; i < distances.length; i++) if (numAt(distances, i) < numAt(distances, id)) id = i
  return { id, distances }
}

/** 1-D codebooks {−1, 0, 1} × step, each level 4 times finer (`toy_codebooks`). */
export function toyCodebooks(levels: number, step = 1): number[][] {
  return Array.from({ length: levels }, (_, i) => [-1, 0, 1].map((v) => (v * step) / 4 ** i))
}

export interface ResidualLevel {
  codebook: number[]
  id: number
  entry: number
  approx: number
  leftover: number
}

/** Residual quantization of one number (`residual_quantize`): quantize, then quantize what's left. */
export function residualQuantize1D(value: number, codebooks: readonly number[][]): ResidualLevel[] {
  const levels: ResidualLevel[] = []
  let leftover = value
  let approx = 0
  for (const codebook of codebooks) {
    const { id } = nearestEntry([leftover], codebook.map((v) => [v]))
    const entry = numAt(codebook, id)
    approx += entry
    leftover -= entry
    levels.push({ codebook: [...codebook], id, entry, approx, leftover })
  }
  return levels
}

// ───────────────────────── contrastive matching (CLIP) ─────────────────────────

function unit(v: readonly number[]): number[] {
  const length = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1
  return v.map((x) => x / length)
}

/** Cosine similarity of every image with every caption, the per-row softmax, and CLIP's two-way loss (`clip_loss`). */
export function clipScores(
  images: readonly (readonly number[])[],
  captions: readonly (readonly number[])[],
  temperature: number,
): { sims: number[][]; rowProbs: number[][]; loss: number } {
  const u = images.map(unit)
  const c = captions.map(unit)
  const sims = u.map((a) => c.map((b) => a.reduce((s, x, i) => s + x * numAt(b, i), 0)))
  const rowProbs = sims.map((row) => softmax(row.map((s) => s / temperature)))
  const colProbs = (sims[0] ?? []).map((_, j) => softmax(sims.map((row) => numAt(row, j) / temperature)))
  const n = sims.length
  let loss = 0
  for (let i = 0; i < n; i++) loss += -Math.log(numAt(rowProbs[i], i)) - Math.log(numAt(colProbs[i], i))
  return { sims, rowProbs, loss: loss / (2 * n) }
}

// ───────────────────────── diffusion ─────────────────────────

/** The four 2-D "images" and their two captions (0 = top row, 1 = bottom row): `TOY_DATA`, `TOY_LABELS`. */
export const TOY_DATA: Vec2[] = [
  [-2, 1],
  [2, 1],
  [-1, -2],
  [1, -2],
]
export const TOY_LABELS = [0, 0, 1, 1]

/** Noise sizes from big to small, evenly spaced on a log scale, then 0 (`noise_levels`). */
export function noiseLevels(nSteps = 12, sigmaMax = 10, sigmaMin = 0.02): number[] {
  const ratio = (sigmaMin / sigmaMax) ** (1 / (nSteps - 1))
  return [...Array.from({ length: nSteps }, (_, i) => sigmaMax * ratio ** i), 0]
}

/** The exact best clean guess for a noisy point: a softmax-weighted average of the data (`optimal_denoiser`). */
export function optimalDenoiser(x: Vec2, sigma: number, data: readonly Vec2[]): { guess: Vec2; weights: number[] } {
  const weights = softmax(data.map((point) => -squaredDistance(x, point) / (2 * sigma * sigma)))
  const guess: Vec2 = [0, 0]
  data.forEach((point, i) => {
    guess[0] += numAt(weights, i) * point[0]
    guess[1] += numAt(weights, i) * point[1]
  })
  return { guess, weights }
}

/** Classifier-free guidance: u + s · (c − u), with c from the captioned data only (`guided_denoiser`). */
export function guidedGuess(x: Vec2, sigma: number, data: readonly Vec2[], labels: readonly number[], label: number, scale: number): Vec2 {
  const u = optimalDenoiser(x, sigma, data).guess
  const c = optimalDenoiser(x, sigma, data.filter((_, i) => labels[i] === label)).guess
  return [u[0] + scale * (c[0] - u[0]), u[1] + scale * (c[1] - u[1])]
}

/**
 * Every sample's position at every step (`diffusion_sample`): jump to the guess, then put back
 * sigma_next / sigma of the current noise. Returns positions[step][sample], steps 0..sigmas.length − 1.
 */
export function diffusionTrajectories(
  denoise: (x: Vec2, sigma: number) => Vec2,
  nSamples: number,
  sigmas: readonly number[],
  seed = 0,
): Vec2[][] {
  const noise = seededNormals(2 * nSamples, seed)
  let xs: Vec2[] = Array.from({ length: nSamples }, (_, i) => [numAt(sigmas, 0) * numAt(noise, 2 * i), numAt(sigmas, 0) * numAt(noise, 2 * i + 1)])
  const steps: Vec2[][] = [xs]
  for (let s = 0; s + 1 < sigmas.length; s++) {
    const sigma = numAt(sigmas, s)
    const keep = numAt(sigmas, s + 1) / sigma
    xs = xs.map((x) => {
      const g = denoise(x, sigma)
      return [g[0] + keep * (x[0] - g[0]), g[1] + keep * (x[1] - g[1])]
    })
    steps.push(xs)
  }
  return steps
}

// ───────────────────────── spectrogram ─────────────────────────

/** A low note (k1 cycles per frame) for the first half, then a high one (k2) (`two_tone`). */
export function twoTone(frame = 16, nFrames = 4, k1 = 2, k2 = 5): number[] {
  const samples: number[] = []
  for (let f = 0; f < nFrames; f++) {
    const k = f < Math.floor(nFrames / 2) ? k1 : k2
    for (let j = 0; j < frame; j++) samples.push(Math.cos((2 * Math.PI * k * j) / frame))
  }
  return samples
}

/** Strength of frequencies 0..frame/2 in each non-overlapping frame: dot products with cos and sin waves (`spectrogram`). */
export function spectrogramOf(signal: readonly number[], frame: number): number[][] {
  const rows: number[][] = []
  for (let start = 0; start + frame <= signal.length; start += frame) {
    const chunk = signal.slice(start, start + frame)
    const row: number[] = []
    for (let k = 0; k <= frame / 2; k++) {
      let re = 0
      let im = 0
      chunk.forEach((v, j) => {
        re += v * Math.cos((2 * Math.PI * k * j) / frame)
        im += v * Math.sin((2 * Math.PI * k * j) / frame)
      })
      row.push(Math.sqrt(re * re + im * im))
    }
    rows.push(row)
  }
  return rows
}

// ───────────────────────── world models ─────────────────────────

export type Move = [state: number, action: number, next: number]

export const ACTION_LEFT = 0
export const ACTION_RIGHT = 1

/** Example moves in a corridor with walls at both ends; `slipAt` adds one failed "right" there (`corridor_moves`). */
export function corridorMoves(width = 5, slipAt: number | null = null): Move[] {
  const moves: Move[] = []
  for (let s = 0; s < width; s++) {
    moves.push([s, ACTION_LEFT, Math.max(s - 1, 0)])
    moves.push([s, ACTION_RIGHT, Math.min(s + 1, width - 1)])
  }
  if (slipAt !== null) moves.push([slipAt, ACTION_RIGHT, slipAt])
  return moves
}

/** P[s][a][s'] = the fraction of times s' followed (s, a); unseen pairs stay put (`count_world_model`). */
export function countWorldModel(moves: readonly Move[], nStates: number, nActions: number): number[][][] {
  const counts = Array.from({ length: nStates }, () => Array.from({ length: nActions }, () => new Array<number>(nStates).fill(0)))
  for (const [s, a, next] of moves) {
    const slot = counts[s]?.[a]
    if (slot) slot[next] = (slot[next] ?? 0) + 1
  }
  return counts.map((row, s) =>
    row.map((c) => {
      const total = c.reduce((x, y) => x + y, 0)
      if (total === 0) return c.map((_, i) => (i === s ? 1 : 0))
      return c.map((v) => v / total)
    }),
  )
}

/** Where the agent might be after `actions`, rolled forward in imagination only (`imagine`). */
export function imagine(P: readonly number[][][], start: number, actions: readonly number[]): number[] {
  let belief: number[] = P.map((_, i) => (i === start ? 1 : 0))
  for (const a of actions) {
    const next = new Array<number>(P.length).fill(0)
    belief.forEach((b, s) => (P[s]?.[a] ?? []).forEach((p, s2) => (next[s2] = numAt(next, s2) + b * p)))
    belief = next
  }
  return belief
}

/** Frame by frame: each next position is the most likely one after the key press (`play`, tokens only). */
export function playPositions(P: readonly number[][][], start: number, actions: readonly number[]): number[] {
  const positions = [start]
  for (const a of actions) {
    const row = P[positions.at(-1) ?? start]?.[a] ?? []
    positions.push(row.indexOf(Math.max(...row)))
  }
  return positions
}
