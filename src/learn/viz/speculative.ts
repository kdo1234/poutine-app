/**
 * Pure TS accept/reject math for the `speculative-draft` bespoke viz. No
 * React/DOM imports.
 *
 * Each round, a small "draft" model proposes `k` tokens; the big model
 * checks them in a single forward pass and accepts a prefix of them (it
 * rejects at the first token it disagrees with, then supplies one token of
 * its own — a correction, or a bonus token when the whole draft was
 * accepted). The win: producing `n` tokens this way costs one big-model
 * pass per round instead of one per token.
 */

/** Deterministic "random-looking" value in [0, 1), seeded by two integers, so a round's accept pattern is reproducible. */
function pseudoRandom01(i: number, j: number): number {
  const seed = Math.sin(i * 37.719 + j * 91.345) * 10000
  return seed - Math.floor(seed)
}

/** Per-token accept/reject pattern for one round of `k` drafted tokens. */
function draftAcceptance(round: number, k: number, acceptanceRate: number): boolean[] {
  return Array.from({ length: k }, (_, i) => pseudoRandom01(round, i) < acceptanceRate)
}

/** How many leading tokens are accepted before the first rejection (or all of them, if none is rejected). */
export function acceptedPrefixLength(accepts: boolean[]): number {
  const firstReject = accepts.findIndex((a) => !a)
  return firstReject === -1 ? accepts.length : firstReject
}

export interface SpeculativeStepResult {
  accepts: boolean[]
  /** Drafted tokens accepted before the first rejection. */
  acceptedCount: number
  /** Tokens actually produced this round: the accepted prefix, plus one the big model always supplies (a correction after a rejection, or a bonus token when the whole draft was accepted). */
  tokensProduced: number
  /** Big-model forward passes used this round — always 1: verifying the whole draft is a single pass. */
  bigModelPasses: number
  /** Passes a token-by-token (non-speculative) big model would have needed for the same `tokensProduced`, minus the 1 pass actually used. */
  passesSaved: number
}

export function speculativeStep(round: number, k: number, acceptanceRate: number): SpeculativeStepResult {
  const accepts = draftAcceptance(round, k, acceptanceRate)
  const acceptedCount = acceptedPrefixLength(accepts)
  const tokensProduced = acceptedCount + 1
  return {
    accepts,
    acceptedCount,
    tokensProduced,
    bigModelPasses: 1,
    passesSaved: tokensProduced - 1,
  }
}

/** Runs `rounds` speculative-decoding rounds and returns each round's result plus the running total of passes saved. */
export function runSpeculativeSteps(rounds: number, k: number, acceptanceRate: number): SpeculativeStepResult[] {
  return Array.from({ length: rounds }, (_, i) => speculativeStep(i, k, acceptanceRate))
}
