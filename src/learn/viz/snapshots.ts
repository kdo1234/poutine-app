/**
 * Shapes for the bundled snapshots (design doc §10.3) and helpers that turn
 * a raw resolved snapshot into what `matrix`/`distribution` need. Pure TS,
 * no React/DOM imports — `resolveSnapshot` itself (wiring the built pack's
 * `snapshots` map) is owned by the app/UI lane; `token-map` and
 * `logit-lens` read their snapshots directly (their shape doesn't fit
 * `matrix`/`distribution`) using the same `resolveSnapshot` prop.
 */

import { parseSnapshotSource } from './spec'
import type { ResolvedMatrix } from './resolver'

interface AttentionSnapshot {
  prompt: string
  tokens: string[]
  layers: { heads: number[][][] }[]
}

export interface TokenMapSnapshot {
  trained: { text: string; x: number; y: number }[]
  untrained: { text: string; x: number; y: number }[]
}

interface PositionsSnapshot {
  similarity: number[][]
}

interface NextTokenSnapshot {
  prompts: { prompt: string; top: { token: string; logit: number }[] }[]
}

export interface LogitLensSnapshot {
  prompt: string
  tokens: string[]
  layers: { top: { token: string; p: number }[][] }[]
}

function isAttentionSnapshot(v: unknown): v is AttentionSnapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as AttentionSnapshot).layers) && Array.isArray((v as AttentionSnapshot).tokens)
}

function isPositionsSnapshot(v: unknown): v is PositionsSnapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as PositionsSnapshot).similarity)
}

function isNextTokenSnapshot(v: unknown): v is NextTokenSnapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as NextTokenSnapshot).prompts)
}

export function isTokenMapSnapshot(v: unknown): v is TokenMapSnapshot {
  return (
    !!v &&
    typeof v === 'object' &&
    Array.isArray((v as TokenMapSnapshot).trained) &&
    Array.isArray((v as TokenMapSnapshot).untrained)
  )
}

export function isLogitLensSnapshot(v: unknown): v is LogitLensSnapshot {
  return !!v && typeof v === 'object' && Array.isArray((v as LogitLensSnapshot).layers) && Array.isArray((v as LogitLensSnapshot).tokens)
}

export type SnapshotResolveResult = ResolvedMatrix | { error: string }

/** Resolves a `matrix.params.source` of the form `"snapshot:attention:<layer>:<head>"` or `"snapshot:positions"`. */
export function resolveSnapshotMatrix(
  resolveSnapshot: (id: string) => unknown,
  source: string,
): SnapshotResolveResult {
  const parsed = parseSnapshotSource(source)
  if (!parsed) return { error: `not a snapshot source: "${source}"` }
  const raw = resolveSnapshot(parsed.id)
  if (raw === undefined) return { error: `snapshot "${parsed.id}" is not available` }

  if (parsed.id === 'attention') {
    if (!isAttentionSnapshot(raw)) return { error: 'snapshot "attention" has an unexpected shape' }
    const [layerStr, headStr] = (parsed.selector ?? '').split(':')
    const layer = Number(layerStr)
    const head = Number(headStr)
    const matrix = raw.layers[layer]?.heads[head]
    if (!matrix) return { error: `no attention data for layer ${layerStr}, head ${headStr}` }
    return { data: matrix, rowLabels: raw.tokens, colLabels: raw.tokens }
  }

  if (parsed.id === 'positions') {
    if (!isPositionsSnapshot(raw)) return { error: 'snapshot "positions" has an unexpected shape' }
    return { data: raw.similarity }
  }

  return { error: `snapshot "${parsed.id}" is not usable as a matrix` }
}

export interface SnapshotDistribution {
  labels: string[]
  logits: number[]
  prompt?: string
}

/** Resolves a `distribution.params.source` of the form `"snapshot:next-token:<promptIndex>"`. */
export function resolveSnapshotDistribution(
  resolveSnapshot: (id: string) => unknown,
  source: string,
): SnapshotDistribution | { error: string } {
  const parsed = parseSnapshotSource(source)
  if (!parsed || parsed.id !== 'next-token') {
    return { error: `not a "snapshot:next-token:<promptIndex>" source: "${source}"` }
  }
  const raw = resolveSnapshot(parsed.id)
  if (raw === undefined) return { error: 'snapshot "next-token" is not available' }
  if (!isNextTokenSnapshot(raw)) return { error: 'snapshot "next-token" has an unexpected shape' }
  const idx = parsed.selector ? Number(parsed.selector) : 0
  const entry = raw.prompts[idx]
  if (!entry) return { error: `no prompt at index ${idx}` }
  return { labels: entry.top.map((t) => t.token), logits: entry.top.map((t) => t.logit), prompt: entry.prompt }
}
