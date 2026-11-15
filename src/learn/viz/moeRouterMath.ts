/**
 * Pure TS router math for the `moe-router` bespoke viz. No React/DOM
 * imports. Router scores are a deterministic pseudo-random function of
 * (token index, expert index) — no data needed, and the same token always
 * gets the same scores (until a `bias` shifts them, e.g. from the "balance"
 * toggle nudging down an overloaded expert).
 */

import { softmax } from './math'

/** Deterministic "random-looking" value in about [-2, 2], seeded by two integers. */
function pseudoRandom(i: number, j: number): number {
  const seed = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453
  const frac = seed - Math.floor(seed)
  return frac * 4 - 2
}

/** Router scores (softmax probabilities over experts) for one token. */
export function routerScores(tokenIndex: number, nExperts: number, bias: number[] = []): number[] {
  const raw = Array.from({ length: nExperts }, (_, e) => pseudoRandom(tokenIndex, e) + (bias[e] ?? 0))
  return softmax(raw, 1)
}

/** Indices of the `k` highest-scoring experts, highest first (ties broken by lower index). */
export function topKIndices(scores: number[], k: number): number[] {
  const clamped = Math.max(0, Math.min(k, scores.length))
  return scores
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, clamped)
    .map((x) => x.i)
}

export interface RoutingResult {
  /** Per token, the full router-score vector over experts. */
  scores: number[][]
  /** Per token, the indices of its chosen top-k experts. */
  chosen: number[][]
  /** Per expert, how many of the `nTokens` tokens routed to it. */
  loads: number[]
}

export function routeTokens(nTokens: number, nExperts: number, k: number, bias: number[] = []): RoutingResult {
  const scores: number[][] = []
  const chosen: number[][] = []
  const loads = Array.from({ length: nExperts }, () => 0)
  for (let t = 0; t < nTokens; t++) {
    const s = routerScores(t, nExperts, bias)
    const top = topKIndices(s, k)
    scores.push(s)
    chosen.push(top)
    for (const expert of top) loads[expert] = (loads[expert] ?? 0) + 1
  }
  return { scores, chosen, loads }
}

/**
 * One "balance" nudge: pushes down the bias of every expert currently at the
 * maximum load (when that max is above average), so the router favors other
 * experts on the next routing pass. Returns a new bias array.
 */
export function balanceStep(loads: number[], bias: number[]): number[] {
  const maxLoad = Math.max(...loads)
  const avg = loads.reduce((a, b) => a + b, 0) / (loads.length || 1)
  if (maxLoad <= avg) return bias.slice()
  return bias.map((b, i) => (loads[i] === maxLoad ? b - 0.5 : b))
}
