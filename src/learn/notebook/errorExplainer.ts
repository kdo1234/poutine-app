/**
 * Plain-English explanations for the Python/PyTorch errors learners hit most
 * (PLAN §14.3 S5). Pure, no React: `explainError` maps an error (its
 * `ename`/`evalue`, exactly as the kernel reports them) to a short
 * explanation, a fix hint and, for shape errors, the shapes to draw.
 *
 * The patterns are written against the real messages of PyTorch and
 * minitorch (which copies PyTorch's text); `errorExplainer.test.ts` runs
 * them against messages captured from both
 * (`__fixtures__/capture_python_errors.py`).
 *
 * Text may contain `code` in backticks; the UI renders it as code.
 */

import { skipSpace } from '../../domain/lineScan.ts'
import type { ShapeVizParams } from '../viz/spec'
import supportedApi from '../kernel/supportedApi.generated.json' with { type: 'json' }
import { escapeRegExp } from '../../domain/regExpEscape'
import { compareCodePoints } from '../../domain/compareCodePoints'
import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { levenshteinDistance } from '../../domain/editDistance'

type ErrorKind =
  | 'matmul'
  | 'broadcast'
  | 'view'
  | 'index'
  | 'dim'
  | 'unsupported'
  | 'name'
  | 'dtype'
  | 'join'
  | 'item'
  | 'key'
  | 'syntax'
  | 'zero-division'

export interface ErrorExplanation {
  kind: ErrorKind
  /** One or two plain sentences: what went wrong. */
  summary: string
  /** What to try. */
  fix: string
  /** The shapes involved, drawn with the `shape` visual. */
  shapes?: ShapeVizParams
  /** Unsupported calls only: which API list the missing name belongs to, and supported names that look close. */
  unsupported?: { namespace: SupportedNamespace; name: string; suggestions: string[] }
}

export interface ErrorInput {
  ename: string
  evalue: string
  traceback?: string[]
}

/** Another cell of the same notebook, for "defined in a cell you haven't run" hints. */
export interface ContextCell {
  /** How the UI names the cell, e.g. "Notebook cell 1". */
  label: string
  code: string
  /** Has it run since Python last (re)started? */
  hasRun: boolean
}

export interface ErrorContext {
  /** The notebook's other cells, in order. */
  cells?: ContextCell[]
  /** An exercise's starter and the learner's current code, so a check's NameError can spot a renamed function. */
  exercise?: { starter: string; code: string }
}

export type SupportedNamespace = keyof typeof supportedApi

interface ApiEntry {
  name: string
  kind: string
  detail?: string
}

/** Every name the in-app torch supports in `namespace` (from `supportedApi.generated.json`). */
export function supportedNames(namespace: SupportedNamespace): string[] {
  return (supportedApi[namespace] as ApiEntry[]).map((entry) => entry.name)
}

const SHAPE_ERROR_FIX_TRANSPOSE = 'Transposing the second one with `.T` would make it fit.'

function dims(shape: (number | string)[]): string {
  return `(${shape.join(', ')}${shape.length === 1 ? ',' : ''})`
}

function nums(text: string): number[] {
  return text.split(',').map((part) => Number(part.trim())).filter((n) => !Number.isNaN(n))
}

function product(values: number[]): number {
  return values.reduce((a, b) => a * b, 1)
}

// ─── the patterns ───────────────────────────────────────────────────────────

function explainMatmul(evalue: string): ErrorExplanation | null {
  // "mat1 and mat2 shapes cannot be multiplied (4x3 and 4x3)"
  const flat = /mat1 and mat2 shapes cannot be multiplied \((\d+)x(\d+) and (\d+)x(\d+)\)/.exec(evalue)
  if (flat) {
    const [a = 0, b = 0, c = 0, d = 0] = flat.slice(1).map(Number)
    let fix = `Make the inner sizes equal: the first one's last size must match the second one's first size.`
    if (d === b) fix = `${fix} ${SHAPE_ERROR_FIX_TRANSPOSE}`
    else if (a === d) fix = `${fix} Swapping the order (second @ first) would fit.`
    fix = `${fix} (An \`nn.Linear(in, out)\` expects inputs whose last size is \`in\`.)`
    return {
      kind: 'matmul',
      summary: `You're multiplying a ${dims([a, b])} grid by a ${dims([c, d])} grid. For \`@\`, the inner sizes must match — here they are ${b} and ${c}.`,
      fix,
      shapes: {
        op: 'matmul',
        tensors: [
          { name: 'first', shape: [a, b], dims: ['rows', 'inner'] },
          { name: 'second', shape: [c, d], dims: ['inner', 'cols'] },
        ],
      },
    }
  }
  // Batched: "Expected size for first two dimensions of batch2 tensor to be: [2, 4] but got: [2, 5]."
  const batched = /Expected size for first two dimensions of batch2 tensor to be: \[(\d+), (\d+)\] but got: \[(\d+), (\d+)\]/.exec(evalue)
  if (batched) {
    const [batch = 0, want = 0, , got = 0] = batched.slice(1).map(Number)
    return {
      kind: 'matmul',
      summary: `You're multiplying two stacks of ${batch} grids with \`@\`. Each grid in the first has ${want} columns, but each grid in the second has ${got} rows — those inner sizes must match.`,
      fix: 'Check the last size of the first tensor against the second-to-last size of the second one. A `.transpose(-2, -1)` on the second one often fixes it (as in `q @ k.transpose(-2, -1)`).',
      shapes: {
        op: 'matmul',
        tensors: [
          { name: 'first', shape: [batch, '…', want], dims: ['batch', 'rows', 'inner'] },
          { name: 'second', shape: [batch, got, '…'], dims: ['batch', 'inner', 'cols'] },
        ],
      },
    }
  }
  // 1-D @ 1-D: "inconsistent tensor size, expected tensor [3] and src [4] to have the same number of elements, ..."
  const dot = /inconsistent tensor size, expected tensor \[(\d+)\] and src \[(\d+)\]/.exec(evalue)
  if (dot) {
    const [a = 0, b = 0] = dot.slice(1).map(Number)
    return {
      kind: 'matmul',
      summary: `A dot product pairs up the numbers of two lists one by one, so both need the same length — one has ${a}, the other ${b}.`,
      fix: 'Make both vectors the same length.',
      shapes: { op: 'matmul', tensors: [{ name: 'first', shape: [a] }, { name: 'second', shape: [b] }] },
    }
  }
  return null
}

function explainBroadcast(evalue: string): ErrorExplanation | null {
  // "The size of tensor a (3) must match the size of tensor b (4) at non-singleton dimension 1"
  const match = /The size of tensor a \((\d+)\) must match the size of tensor b \((\d+)\) at non-singleton dimension (\d+)/.exec(evalue)
  if (!match) return null
  const [a = 0, b = 0, dim = 0] = match.slice(1).map(Number)
  return {
    kind: 'broadcast',
    summary: `You're combining two tensors number by number (\`+\`, \`-\`, \`*\`, \`/\`, a comparison or a mask). Lined up from the right, each pair of sizes must be equal, or one of them 1. At dimension ${dim} one has ${a} and the other ${b}.`,
    fix: `Make that size match, or make one of them 1 (e.g. with \`.unsqueeze(...)\`) so it's copied across. Printing both \`.shape\`s shows which one is off.`,
    shapes: {
      op: 'broadcast',
      tensors: [
        { name: 'a', shape: ['…', a], dims: ['', `dim ${dim}`] },
        { name: 'b', shape: ['…', b], dims: ['', `dim ${dim}`] },
      ],
    },
  }
}

function explainView(evalue: string): ErrorExplanation | null {
  // "shape '[4, 2]' is invalid for input of size 6"
  const match = /shape '\[([-\d, ]*)\]' is invalid for input of size (\d+)/.exec(evalue)
  if (!match) return null
  const target = nums(match[1] ?? '')
  const size = Number(match[2])
  const known = target.filter((d) => d !== -1)
  const infer = target.includes(-1)
  const summary = infer
    ? `\`.view\`/\`.reshape\` only rearranges the numbers. \`-1\` means "work this size out", but ${size} numbers can't be split evenly into ${dims(target)} — ${size} isn't a multiple of ${product(known)}.`
    : `\`.view\`/\`.reshape\` only rearranges the numbers; it can't add or drop any. Your tensor has ${size} numbers, but ${dims(target)} needs ${product(target)}.`
  return {
    kind: 'view',
    summary,
    fix: `Pick sizes that multiply to ${size}${exampleShapes(size, target.length)}.`,
    shapes: {
      op: 'view',
      tensors: [
        { name: `your tensor (${size} numbers)`, shape: [size] },
        { name: infer ? 'asked for' : `asked for (${product(target)} numbers)`, shape: target },
      ],
    },
  }
}

/** A couple of shapes with `ndim` dims whose sizes multiply to `size`, e.g. ", such as (2, 3) or (3, 2)". */
function exampleShapes(size: number, ndim: number): string {
  if (ndim <= 1) return `, such as (${size},)`
  const pairs: string[] = []
  for (let d = 2; d < size && pairs.length < 2; d += 1) {
    if (size % d === 0) pairs.push(dims([...Array<number>(ndim - 2).fill(1), d, size / d]))
  }
  return pairs.length > 0 ? `, such as ${pairs.join(' or ')}` : ''
}

function explainIndex(ename: string, evalue: string): ErrorExplanation | null {
  // "index 5 is out of bounds for dimension 0 with size 3"
  const tensor = /index (-?\d+) is out of bounds for dimension (\d+) with size (\d+)/.exec(evalue)
  if (tensor) {
    const [index = 0, dim = 0, size = 0] = tensor.slice(1).map(Number)
    return {
      kind: 'index',
      summary: `Dimension ${dim} has ${size} entries, numbered 0 to ${size - 1} (or -1 to -${size} counting from the end). Index ${index} is past the end.`,
      fix: `Python counts from 0, so the last entry is ${size - 1} (or -1).`,
      shapes: { op: 'index', tensors: [{ name: `dimension ${dim}`, shape: [size] }] },
    }
  }
  if (ename === 'IndexError' && /index out of range in self/.test(evalue)) {
    return {
      kind: 'index',
      summary: 'An embedding table has one row per token id, and one of your ids is too big for the table (every id must be below `num_embeddings`).',
      fix: 'Compare the largest id (`ids.max()`) with the table size, or make the table bigger.',
    }
  }
  if (ename === 'IndexError' && /(list|tuple|string) index out of range/.test(evalue)) {
    const what = /(list|tuple|string)/.exec(evalue)?.[1] ?? 'list'
    return {
      kind: 'index',
      summary: `You asked for a position past the end of a ${what}. One with n items has positions 0 to n − 1.`,
      fix: `Check \`len(...)\`: the last item is at position \`len(x) - 1\`, or simply \`-1\`.`,
    }
  }
  return null
}

function explainDim(evalue: string): ErrorExplanation | null {
  // "Dimension out of range (expected to be in range of [-2, 1], but got 2)"
  const match = /Dimension out of range \(expected to be in range of \[(-?\d+), (-?\d+)\], but got (-?\d+)\)/.exec(evalue)
  if (!match) return null
  const [, high = 0, got = 0] = match.slice(1).map(Number)
  const ndim = high + 1
  const names = Array.from({ length: ndim }, (_, i) => String(i)).join(', ')
  return {
    kind: 'dim',
    summary: `This tensor has ${ndim} dimension${ndim === 1 ? '' : 's'}, numbered ${names} (or -1 for the last). \`dim=${got}\` doesn't exist.`,
    fix: 'Use `dim=-1` for the last dimension — it works whatever the number of dimensions.',
  }
}

function closeMatches(name: string, candidates: string[]): string[] {
  const lower = name.toLowerCase()
  const scored = candidates
    .map((candidate) => ({ candidate, score: similarity(lower, candidate.toLowerCase()) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || compareCodePoints(a.candidate, b.candidate))
  return scored.slice(0, 3).map((entry) => entry.candidate)
}

/** > 0 when `b` looks like a plausible alternative to `a`: a shared prefix, containment, or a small edit distance. */
function similarity(a: string, b: string): number {
  if (a === b) return 0
  if (b.startsWith(a) || a.startsWith(b)) return 3
  if (a.length >= 3 && (b.includes(a) || a.includes(b))) return 2
  return levenshteinDistance(a, b) <= Math.max(1, Math.floor(Math.min(a.length, b.length) / 3)) ? 1 : 0
}

function explainUnsupported(ename: string, evalue: string): ErrorExplanation | null {
  // "minitorch does not support torch.fft — the lessons only use the subset in TORCH_SUBSET.md"
  const match = /minitorch does not support (.+?) — /.exec(evalue)
  if (!match && ename !== 'UnsupportedError') return null
  const what = match?.[1] ?? evalue
  if (/cross_entropy with probability targets/.test(what)) {
    return explainDtype('expected target dtype to be Long')
  }
  const path = /^([A-Za-z_][\w.]*)/.exec(what)?.[1] ?? what
  const lastDot = path.lastIndexOf('.')
  const owner = lastDot < 0 ? 'torch' : path.slice(0, lastDot)
  const name = lastDot < 0 ? path : path.slice(lastDot + 1)
  const namespace: SupportedNamespace =
    owner === 'Tensor' ? 'Tensor' : owner === 'torch.nn' ? 'torch.nn' : owner === 'torch.nn.functional' ? 'torch.nn.functional' : 'torch'
  const detail = what.slice(path.length).trim()
  return {
    kind: 'unsupported',
    summary: `The Python here runs a small PyTorch made for these lessons, and it doesn't have \`${path}\`${detail ? ` ${detail}` : ''}. Everything the lessons use is supported.`,
    fix: 'Use one of the supported calls instead (the editor suggests them as you type).',
    unsupported: { namespace, name, suggestions: closeMatches(name, supportedNames(namespace)) },
  }
}

/**
 * The target list of `/^\s*([A-Za-z_][\w\s,]*?)\s*(?::[^=]*)?=(?!=)/.exec(line)?.[1]`. The list and the
 * whitespace after it cover the whole run of word, space and comma characters, so the next character
 * is the `:` of an annotation or the `=`; the lazy list ends before that run's trailing whitespace.
 */
export function assignTargets(line: string): string | null {
  const start = skipSpace(line, 0)
  if (!/[A-Za-z_]/u.test(line[start] ?? '')) return null
  let runEnd = start + 1
  while (runEnd < line.length && /[\w\s,]/u.test(line[runEnd] ?? '')) runEnd += 1
  const targets = line.slice(start, start + 1 + line.slice(start + 1, runEnd).trimEnd().length)
  const next = line[runEnd]
  if (next === '=') return line[runEnd + 1] === '=' ? null : targets
  if (next !== ':') return null
  const equals = line.indexOf('=', runEnd + 1)
  return equals >= 0 && line[equals + 1] !== '=' ? targets : null
}

/**
 * The target list of `/^\s*for\s+([\w\s,()]+?)\s+in\s/.exec(line)?.[1]`: the shortest list, taken from
 * the longest whitespace run after `for` that still works, that ends before whitespace and a word `in`.
 */
export function forLoopTargets(line: string): string | null {
  const keyword = skipSpace(line, 0)
  if (!line.startsWith('for', keyword) || !/\s/u.test(line[keyword + 3] ?? '')) return null
  const afterFor = keyword + 3
  const listStart = skipSpace(line, afterFor)
  const length = line.length
  const nextBlocked = new Array<number>(length + 1).fill(length)
  const nextIn = new Array<number>(length + 3).fill(-1)
  const spaceRunStart = new Array<number>(length + 1).fill(0)
  for (let i = length - 1; i >= 0; i -= 1) {
    nextBlocked[i] = /[\w\s,()]/u.test(line[i] ?? '') ? (nextBlocked[i + 1] ?? length) : i
    const isIn = line.startsWith('in', i) && i > 0 && /\s/u.test(line[i - 1] ?? '') && /\s/u.test(line[i + 2] ?? '')
    nextIn[i] = isIn ? i : (nextIn[i + 1] ?? -1)
  }
  for (let i = 1; i < length; i += 1) spaceRunStart[i] = /\s/u.test(line[i - 1] ?? '') ? (spaceRunStart[i - 1] ?? i) : i
  for (let start = listStart; start > afterFor; start -= 1) {
    const inAt = nextIn[start + 2] ?? -1
    if (inAt < 0) continue
    const end = Math.max(spaceRunStart[inAt] ?? inAt, start + 1)
    if (end <= inAt - 1 && (nextBlocked[start] ?? length) >= end) return line.slice(start, end)
  }
  return null
}

/** Where `name` gets a value in `code`: an assignment, `def`, `class`, `for`, `with … as`, or `import`. */
export function definesName(code: string, name: string): boolean {
  const escaped = escapeRegExp(name)
  const word = new RegExp(`(?<![\\w.])${escaped}(?!\\w)`)
  return markdownTextLines(code).some((line) => {
    // `a = …`, `a, b = …`, `a: int = …` (not `==`, `f(a=1)` or `d[a] = …`)
    const assign = assignTargets(line)
    if (assign !== null && assign.split(',').some((target) => target.trim() === name)) return true
    const binding = /^\s*(?:(?:async\s+)?(?:def|class)\s+(\w+)|(?:import|from)\s)/.exec(line)
    if (binding?.[1] === name) return true
    const loopTargets = binding ? null : forLoopTargets(line)
    if (loopTargets !== null && word.test(loopTargets)) return true
    if (/^\s*(?:import|from)\s/.test(line) && word.test(line.replace(/^\s*from\s+\S+/, ''))) return true
    return new RegExp(`\\bas\\s+${escaped}(?!\\w)`).test(line)
  })
}

function explainName(evalue: string, context: ErrorContext): ErrorExplanation | null {
  // "name 'x' is not defined"
  const match = /name '([A-Za-z_]\w*)' is not defined/.exec(evalue)
  if (!match) return null
  const name = match[1] ?? ''
  if (context.exercise && definesName(context.exercise.starter, name) && !definesName(context.exercise.code, name)) {
    return {
      kind: 'name',
      summary: `The check calls \`${name}\`, but your code no longer defines it — the starter did.`,
      fix: `Keep the name from the starter (\`${name}\`), and write your answer inside it.`,
    }
  }
  const owner = context.cells?.find((cell) => definesName(cell.code, name))
  if (owner && !owner.hasRun) {
    return {
      kind: 'name',
      summary: `\`${name}\` is set in ${owner.label}, which hasn't run yet, so Python doesn't know it.`,
      fix: `Run ${owner.label} first (Run all runs every cell in order).`,
    }
  }
  if (owner) {
    return {
      kind: 'name',
      summary: `\`${name}\` is set in ${owner.label}, but Python doesn't know it right now — probably because Python restarted since that cell ran.`,
      fix: `Run ${owner.label} again, then this one.`,
    }
  }
  const common: Record<string, string> = { np: '`import numpy as np`', math: '`import math`', F: '`import torch.nn.functional as F`', nn: '`import torch.nn as nn`' }
  const imported = common[name]
  return {
    kind: 'name',
    summary: `Python doesn't know \`${name}\` yet: nothing has given it a value.`,
    fix: imported ? `Add ${imported} at the top.` : 'Check the spelling, or set it (for example `' + name + ' = ...`) before this line.',
  }
}

function explainDtype(evalue: string): ErrorExplanation | null {
  const wholeNumbers = 'whole numbers (a `long` tensor)'
  if (/scalar types: Long, Int; but got torch\.\w*Float\w*Tensor/.test(evalue) || /arguments for embedding/.test(evalue)) {
    return {
      kind: 'dtype',
      summary: `An embedding looks up rows by token id, so the ids must be ${wholeNumbers} — you gave it decimal numbers (\`float\`).`,
      fix: 'Convert with `ids.long()`, or build them with `torch.tensor([...], dtype=torch.long)`.',
    }
  }
  const same = /expected m1 and m2 to have the same dtype, but got: (\w+) != ([\w ]+)/.exec(evalue)
  if (same) {
    return {
      kind: 'dtype',
      summary: `Both sides of \`@\` must hold the same kind of number: one is \`${same[1] ?? ''}\`, the other \`${(same[2] ?? '').replace('long long', 'long')}\`. (\`float\` = decimals, \`long\` = whole numbers.)`,
      fix: 'Convert the whole-number one with `.float()`.',
    }
  }
  if (/expected target dtype to be Long/.test(evalue) || /expected scalar type Long but found Float/.test(evalue)) {
    return {
      kind: 'dtype',
      summary: `\`F.cross_entropy\` wants the right answers as token ids — ${wholeNumbers} — not decimal numbers.`,
      fix: 'Convert the targets with `targets.long()`, or build them with `dtype=torch.long`.',
    }
  }
  if (/tensors used as indices must be long, int, byte or bool tensors/.test(evalue)) {
    return {
      kind: 'dtype',
      summary: `To pick entries with a tensor, it must hold ${wholeNumbers} or True/False — yours holds decimal numbers.`,
      fix: 'Convert the index with `.long()`.',
    }
  }
  return null
}

function explainJoin(evalue: string): ErrorExplanation | null {
  // "Sizes of tensors must match except in dimension 0. Expected size 3 but got size 4 for tensor number 1 in the list."
  const cat = /Sizes of tensors must match except in dimension (\d+)\. Expected size (\d+) but got size (\d+) for tensor number (\d+)/.exec(evalue)
  if (cat) {
    const [dim = 0, want = 0, got = 0, index = 0] = cat.slice(1).map(Number)
    return {
      kind: 'join',
      summary: `\`torch.cat\` glues tensors together along dimension ${dim}; every other size must be the same. Tensor number ${index} has ${got} where the first has ${want}.`,
      fix: `Check the shapes (\`.shape\`) of the tensors you pass, or glue along a different \`dim\`.`,
    }
  }
  // "stack expects each tensor to be equal size, but got [3] at entry 0 and [4] at entry 1"
  const stack = /stack expects each tensor to be equal size, but got \[([\d, ]*)\] at entry (\d+) and \[([\d, ]*)\] at entry (\d+)/.exec(evalue)
  if (stack) {
    const first = nums(stack[1] ?? '')
    const second = nums(stack[3] ?? '')
    return {
      kind: 'join',
      summary: `\`torch.stack\` piles tensors on top of each other, so they must all have exactly the same shape — entry ${stack[2]} is ${dims(first)} and entry ${stack[4]} is ${dims(second)}.`,
      fix: 'Make them the same shape first (or use `torch.cat` to join them end to end).',
      shapes: { tensors: [{ name: `entry ${stack[2]}`, shape: first }, { name: `entry ${stack[4]}`, shape: second }] },
    }
  }
  return null
}

function explainItem(evalue: string): ErrorExplanation | null {
  const match = /a Tensor with (\d+) elements cannot be converted to Scalar/.exec(evalue)
  if (!match) return null
  return {
    kind: 'item',
    summary: `\`.item()\` turns a one-number tensor into a plain Python number, but this tensor holds ${match[1]} numbers.`,
    fix: 'Pick one number first (`t[0].item()`), reduce it (`t.sum().item()`), or use `.tolist()` for all of them.',
  }
}

export function explainError(error: ErrorInput, context: ErrorContext = {}): ErrorExplanation | null {
  const { ename, evalue } = error
  if (ename === 'SyntaxError' || ename === 'IndentationError' || ename === 'TabError') {
    const line = /line (\d+)/.exec(evalue)?.[1]
    const where = line ? ` on line ${line}` : ''
    return {
      kind: 'syntax',
      summary:
        ename === 'SyntaxError'
          ? `Python couldn't read the code${where}, so nothing ran.`
          : `The spaces at the start of a line${where} don't line up, so nothing ran. Python uses indentation to group lines.`,
      fix: ename === 'SyntaxError' ? 'Look for a missing bracket, quote, colon or comma on that line or the one before.' : 'Indent lines in the same block by the same amount (4 spaces).',
    }
  }
  if (ename === 'NameError') return explainName(evalue, context)
  if (ename === 'KeyError') {
    return {
      kind: 'key',
      summary: `The dictionary has no key ${evalue}.`,
      fix: 'Check the key is there with `key in d`, or use `d.get(key, default)` to get a default instead.',
    }
  }
  if (ename === 'ZeroDivisionError') {
    return { kind: 'zero-division', summary: 'Dividing by zero has no answer.', fix: 'Check the number you divide by before dividing.' }
  }
  return (
    explainUnsupported(ename, evalue) ??
    explainMatmul(evalue) ??
    explainBroadcast(evalue) ??
    explainView(evalue) ??
    explainDtype(evalue) ??
    explainDim(evalue) ??
    explainIndex(ename, evalue) ??
    explainJoin(evalue) ??
    explainItem(evalue)
  )
}

/** The 1-based line of the learner's code the error came from (the last `<cell>` frame), if the traceback says. */
export function errorLine(traceback: string[] = []): number | null {
  for (let i = traceback.length - 1; i >= 0; i -= 1) {
    const match = /File "<cell>", line (\d+)/.exec(traceback[i] ?? '')
    if (match) return Number(match[1])
  }
  return null
}
