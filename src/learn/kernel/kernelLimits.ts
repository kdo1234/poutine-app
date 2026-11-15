/** Same stdout cap as `sandboxMaxOutputBytes` on the Mac Learn host. */
export const learnKernelMaxStdoutBytes = 64 * 1024 * 1024

export interface KernelOutputBudget {
  bytes: number
  capped: boolean
}

/** Prefix of `text` whose UTF-8 encoding fits in `maxBytes`. A code point that would split is left out. */
export function truncateUtf8ToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const encoder = new TextEncoder()
  let bytes = 0
  let end = 0
  for (const char of text) {
    const size = encoder.encode(char).byteLength
    if (bytes + size > maxBytes) break
    bytes += size
    end += char.length
  }
  return text.slice(0, end)
}

/**
 * Counts `text` toward the Learn kernel output cap. A payload that does not fit is
 * truncated to the remaining bytes and marks the budget capped.
 */
export function claimKernelOutput(
  budget: KernelOutputBudget,
  text: string,
  limit = learnKernelMaxStdoutBytes,
): { text: string; overflow: boolean } {
  if (budget.capped) return { text: '', overflow: true }
  const size = new TextEncoder().encode(text).byteLength
  const room = limit - budget.bytes
  if (size <= room) {
    budget.bytes += size
    return { text, overflow: false }
  }
  const truncated = truncateUtf8ToBytes(text, Math.max(0, room))
  budget.bytes = Math.max(budget.bytes, limit)
  budget.capped = true
  return { text: truncated, overflow: true }
}

export interface BoundedKernelText {
  text: string
  include: boolean
}

/** One field of a kernel error or display, counted toward the stdout cap. */
export function takeKernelText(
  budget: KernelOutputBudget,
  text: string,
  limit = learnKernelMaxStdoutBytes,
): BoundedKernelText {
  if (budget.capped) return { text: '', include: false }
  const claimed = claimKernelOutput(budget, text, limit)
  if (claimed.overflow && claimed.text.length === 0) return { text: '', include: false }
  return { text: claimed.text, include: true }
}

export interface BoundedKernelErrorFields {
  ename: string
  evalue: string
  traceback: string[]
}

/**
 * Bounds an error's name, then its message, then its traceback. Undefined when
 * every field misses the remaining budget, so the caller posts nothing.
 */
export function boundKernelErrorFields(
  budget: KernelOutputBudget,
  error: { ename: string; evalue: string; traceback: readonly string[] },
  limit = learnKernelMaxStdoutBytes,
): BoundedKernelErrorFields | undefined {
  if (budget.capped) return undefined
  const name = takeKernelText(budget, error.ename, limit)
  const value = takeKernelText(budget, error.evalue, limit)
  const traceback: string[] = []
  for (const line of error.traceback) {
    const taken = takeKernelText(budget, line, limit)
    if (!taken.include) break
    traceback.push(taken.text)
    if (budget.capped) break
  }
  if (!name.include && !value.include && traceback.length === 0) return undefined
  return {
    ename: name.include ? name.text : '',
    evalue: value.include ? value.text : '',
    traceback,
  }
}

/** A test failure's bounded fields. `stage` is copied; no other property is. */
export function boundKernelTestError<T extends { ename: string; evalue: string; traceback: readonly string[]; stage: 'code' | 'test' }>(
  budget: KernelOutputBudget,
  error: T,
  limit = learnKernelMaxStdoutBytes,
): { ename: string; evalue: string; traceback: string[]; stage: T['stage'] } | undefined {
  const bounded = boundKernelErrorFields(budget, error, limit)
  if (!bounded) return undefined
  return { ename: bounded.ename, evalue: bounded.evalue, traceback: bounded.traceback, stage: error.stage }
}

export type KernelDisplayDecision = 'post' | 'drop' | 'exhausted'

/** Serializes a lab display and counts it. A payload that does not fit is dropped and exhausts the budget. */
export function kernelDisplayDecision(
  budget: KernelOutputBudget,
  viz: unknown,
  limit = learnKernelMaxStdoutBytes,
): KernelDisplayDecision {
  if (budget.capped) return 'exhausted'
  let encoded: string
  try {
    encoded = JSON.stringify(viz) ?? ''
  } catch {
    // best-effort: a viz that cannot be encoded is dropped, like one over the limit
    return 'drop'
  }
  const claimed = claimKernelOutput(budget, encoded, limit)
  return claimed.overflow ? 'exhausted' : 'post'
}
