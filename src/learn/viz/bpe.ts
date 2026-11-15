/**
 * Pure TS byte-pair-encoding (BPE) trainer for the `bpe-stepper` bespoke viz.
 * No React/DOM imports.
 *
 * Operates on Unicode code points (`Array.from(text)`), not raw UTF-8 bytes —
 * "byte/char level" per the design doc means each input character starts as
 * its own atomic token, same as the classic Sennrich et al. walkthrough.
 *
 * Tie-break rule (documented in docs/learn-module-design.md §3): when several
 * pair *types* share the highest count, the merge picks whichever pair's
 * first (leftmost) occurrence appears earliest in the current sequence. This
 * is deterministic but can diverge from some textbook walkthroughs of
 * "aaabdaaabac" at the second merge (some pick "ab" over the earlier-occurring
 * "Za"); both are valid BPE — see `runBpe` doctest in `bpe.test.ts`.
 */

export interface BpePairCount {
  a: string
  b: string
  count: number
  /** Index of this pair's first (leftmost) occurrence in the sequence. */
  firstIndex: number
}

interface BpeMerge {
  a: string
  b: string
  newToken: string
  count: number
}

export interface BpeStep {
  /** Token sequence at this step (step 0 is the untouched input). */
  tokens: string[]
  /** Pair counts for `tokens`, sorted by count desc, then by first occurrence asc. */
  pairCounts: BpePairCount[]
  /** The merge that produced `tokens` from the previous step; undefined for step 0. */
  merge?: BpeMerge
}

/** New token names, assigned in this order as merges happen (matches the classic "Z, Y, X, …" example). Falls back to "Z1", "Z2", … past 26 merges. */
const MERGE_NAMES = 'ZYXWVUTSRQPONMLKJIHGFEDCBA'.split('')

function nameForMergeIndex(index: number): string {
  return MERGE_NAMES[index] ?? `Z${index - MERGE_NAMES.length + 1}`
}

/** Counts adjacent pairs in `tokens`, sorted by count desc then first-occurrence index asc. */
export function countPairs(tokens: string[]): BpePairCount[] {
  const byKey = new Map<string, BpePairCount>()
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i] ?? ''
    const b = tokens[i + 1] ?? ''
    const key = `${a}\u0000${b}`
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
    } else {
      byKey.set(key, { a, b, count: 1, firstIndex: i })
    }
  }
  return [...byKey.values()].sort((x, y) => y.count - x.count || x.firstIndex - y.firstIndex)
}

function applyMerge(tokens: string[], a: string, b: string, newToken: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    if (i < tokens.length - 1 && tokens[i] === a && tokens[i + 1] === b) {
      out.push(newToken)
      i += 2
    } else {
      out.push(tokens[i] ?? '')
      i += 1
    }
  }
  return out
}

/**
 * Runs BPE merges on `text` until no pair repeats (count < 2) or `maxMerges`
 * is reached, whichever comes first. Returns the full step history,
 * `steps[0]` being the unmerged input.
 */
export function runBpe(text: string, maxMerges = Infinity): BpeStep[] {
  const initialTokens = Array.from(text)
  const steps: BpeStep[] = [{ tokens: initialTokens, pairCounts: countPairs(initialTokens) }]

  let mergeIndex = 0
  while (mergeIndex < maxMerges) {
    const prev = steps.at(-1)
    const top = prev?.pairCounts[0]
    if (!prev || !top || top.count < 2) break
    const newToken = nameForMergeIndex(mergeIndex)
    const tokens = applyMerge(prev.tokens, top.a, top.b, newToken)
    steps.push({
      tokens,
      pairCounts: countPairs(tokens),
      merge: { a: top.a, b: top.b, newToken, count: top.count },
    })
    mergeIndex += 1
  }
  return steps
}

/**
 * GPT-2's pre-split (PLAN.md §21; `SPLIT_PATTERN` in python/learn/gpt2_reference.py): word-like chunks with
 * their leading space attached, so "the cat" → ["the", " cat"]. Merges never cross a chunk.
 */
const GPT2_SPLIT = /'(?:[sdmt]|ll|ve|re)| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu

export function gpt2Chunks(text: string): string[] {
  return text.match(GPT2_SPLIT) ?? []
}

/** A chunked run's step: the same fields, plus the tokens grouped by chunk. */
export interface BpeChunkedStep extends BpeStep {
  chunks: string[][]
}

function countPairsInChunks(chunks: string[][]): BpePairCount[] {
  const byKey = new Map<string, BpePairCount>()
  let offset = 0
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const a = chunk[i] ?? ''
      const b = chunk[i + 1] ?? ''
      const key = `${a} ${b}`
      const existing = byKey.get(key)
      if (existing) existing.count += 1
      else byKey.set(key, { a, b, count: 1, firstIndex: offset + i })
    }
    offset += chunk.length
  }
  return [...byKey.values()].sort((x, y) => y.count - x.count || x.firstIndex - y.firstIndex)
}

/**
 * BPE the way GPT-2 trains it: split into chunks first, count and merge pairs only inside each chunk. A merged
 * token is named by its text ("a" + "t" → "at"), since chunks keep merges readable.
 */
export function runBpeChunked(text: string, maxMerges = Infinity): BpeChunkedStep[] {
  const first = gpt2Chunks(text).map((chunk) => Array.from(chunk))
  const steps: BpeChunkedStep[] = [{ chunks: first, tokens: first.flat(), pairCounts: countPairsInChunks(first) }]
  while (steps.length - 1 < maxMerges) {
    const prev = steps.at(-1)
    const top = prev?.pairCounts[0]
    if (!prev || !top || top.count < 2) break
    const newToken = top.a + top.b
    const chunks = prev.chunks.map((chunk) => applyMerge(chunk, top.a, top.b, newToken))
    steps.push({ chunks, tokens: chunks.flat(), pairCounts: countPairsInChunks(chunks), merge: { a: top.a, b: top.b, newToken, count: top.count } })
  }
  return steps
}
