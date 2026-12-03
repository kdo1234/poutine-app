/**
 * Which gate a commit runs (GATE-CUTS): the rule scripts/git-hooks/commit_msg.py cannot hold, because
 * runs never edit that file. The hook runs `npm run gate:quick` or `npm run gate` and the gate (scripts/gate.mjs
 * hookCommitMode) refines it here, from the commit itself, never from a flag or an env value:
 *  - `quick`: a commit with a `Plan-Item:` trailer on fix/review-findings, item/* or side/*, a Done commit and
 *    a pick in progress included. Full runs in the scheduled gates (POUTINE_GATE_FULL=1, --slow, --all).
 *  - `full`: everything else, and anything that cannot be read (fail closed).
 */

/** Branches whose commits run the quick gate. */
export const quickBranch = /^(?:fix\/review-findings|item\/.+|side\/.+)$/u
const planItem = /^Plan-Item: *[A-Za-z0-9][A-Za-z0-9.-]* *$/u
const planItemDone = /^Plan-Item-Done: *[A-Za-z0-9][A-Za-z0-9.-]* *$/u
const planLine = /^Plan-Item[^:]*:/iu

/** True when the trailer block names a Plan-Item and every Plan-Item* line is well formed (the hook's own rule). */
export function hasPlanItem(trailerLines) {
  const lines = trailerLines.map((line) => line.trim()).filter((line) => planLine.test(line))
  return lines.some((line) => planItem.test(line)) && lines.every((line) => planItem.test(line) || planItemDone.test(line))
}

/**
 * @param {{ branch: string | null, trailers: string[], files: string[] }} commit
 * @returns {{ kind: 'quick' | 'full', reason: string }}
 */
export function commitGateKind({ branch, trailers, files }) {
  if (!branch) return { kind: 'full', reason: 'detached HEAD' }
  if (quickBranch.test(branch) && hasPlanItem(trailers) && files.length > 0) return { kind: 'quick', reason: 'a plan commit on an item branch' }
  return { kind: 'full', reason: 'not a plan commit on an item branch' }
}
