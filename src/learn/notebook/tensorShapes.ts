import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { stripLineTail } from '../../domain/trailingTrim.ts'
/**
 * Shape-badge helpers for the notebook's tensor inspector (PLAN §14.3 S4).
 * Pure, no React.
 */

/** `(2, 3, 4)`; a 0-d tensor is `scalar`, a 1-D one `(5,)` like Python prints it. */
export function formatShape(shape: readonly number[]): string {
  if (shape.length === 0) return 'scalar'
  return `(${shape.join(', ')}${shape.length === 1 ? ',' : ''})`
}

/** `torch.float32` → `float32`. */
export function dtypeLabel(dtype: string): string {
  return dtype.replace(/^torch\./, '')
}

// Names the lessons use for tensors whose dims have conventional letters:
// B = batch, T = time (position), C = channels (embedding size), V = vocabulary,
// H = heads, D = size per head.
const HIDDEN = ['x', 'h', 'hidden', 'emb', 'embeddings', 'tok_emb', 'pos_emb', 'out', 'y', 'residual']
const ATTENTION = ['att', 'attn', 'scores', 'wei', 'weights', 'probs', 'attention', 'affinities']
const QKV = ['q', 'k', 'v', 'query', 'key', 'value', 'queries', 'keys', 'values']
const TOKENS = ['idx', 'ids', 'tokens', 'token_ids', 'targets', 'input_ids']

const HINTS: { names: string[]; byRank: Record<number, string[]> }[] = [
  { names: HIDDEN, byRank: { 2: ['T', 'C'], 3: ['B', 'T', 'C'] } },
  { names: QKV, byRank: { 2: ['T', 'C'], 3: ['B', 'T', 'C'], 4: ['B', 'H', 'T', 'D'] } },
  { names: ATTENTION, byRank: { 2: ['T', 'T'], 3: ['B', 'T', 'T'], 4: ['B', 'H', 'T', 'T'] } },
  { names: ['logits'], byRank: { 2: ['T', 'V'], 3: ['B', 'T', 'V'] } },
  { names: TOKENS, byRank: { 1: ['T'], 2: ['B', 'T'] } },
]

/** Letters for each dim when the variable name follows the lessons' conventions (`x` (B, T, C), `logits` (B, T, V), …), else undefined. */
export function hintDimNames(name: string | undefined, rank: number): string[] | undefined {
  if (!name) return undefined
  const key = name.toLowerCase()
  return HINTS.find((hint) => hint.names.includes(key))?.byRank[rank]
}

/** What each letter means, for the badge's tooltip. */
export const DIM_LETTER_MEANINGS: Record<string, string> = {
  B: 'batch: how many sequences at once',
  T: 'time: positions in the sequence',
  C: 'channels: numbers per token',
  V: 'vocabulary: one score per possible token',
  H: 'heads',
  D: 'numbers per head',
}

/** The bare variable name a cell ends on (`x`, `logits`), which names its result; undefined for any other last line. */
export function lastExpressionName(code: string): string | undefined {
  const lines = markdownTextLines(code).map((line) => stripLineTail(line, '#').trim()).filter(Boolean)
  const last = lines[lines.length - 1]
  return last && /^[A-Za-z_]\w*$/.test(last) ? last : undefined
}
