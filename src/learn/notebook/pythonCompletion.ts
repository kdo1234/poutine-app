/**
 * Notebook autocomplete limited to what the in-app PyTorch supports
 * (PLAN §14.3 S7). The names come from `supportedApi.generated.json`, which
 * `npm run learn:pack:build` introspects from minitorch, so a suggestion is
 * never a call that would fail with "minitorch does not support …".
 *
 * - `torch.` → `torch.*`; `torch.nn.` / `nn.` → `torch.nn.*`;
 *   `torch.nn.functional.` / `F.` → `torch.nn.functional.*`; `lab.` → `lab.*`
 * - any other `name.` or `).` / `].` → Tensor methods and attributes
 * - a bare word → the namespaces themselves (`torch`, `nn`, `F`, `lab`)
 *
 * Imported only by the lazily loaded notebook editor, so CodeMirror stays
 * out of eagerly loaded bundles.
 */

import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import supportedApi from '../kernel/supportedApi.generated.json' with { type: 'json' }

type Namespace = keyof typeof supportedApi

interface ApiEntry {
  name: string
  kind: string
  detail?: string
}

const COMPLETION_TYPE: Record<string, string> = {
  module: 'namespace',
  class: 'class',
  function: 'function',
  method: 'method',
  property: 'property',
  constant: 'constant',
}

function toOptions(namespace: Namespace): Completion[] {
  return (supportedApi[namespace] as ApiEntry[]).map((entry) => ({
    label: entry.name,
    type: COMPLETION_TYPE[entry.kind] ?? 'variable',
    ...(entry.detail ? { detail: entry.detail } : {}),
  }))
}

const OPTIONS: Record<Namespace, Completion[]> = {
  torch: toOptions('torch'),
  'torch.nn': toOptions('torch.nn'),
  'torch.nn.functional': toOptions('torch.nn.functional'),
  Tensor: toOptions('Tensor'),
  lab: toOptions('lab'),
}

const ROOTS: Completion[] = [
  { label: 'torch', type: 'namespace', detail: 'PyTorch (the in-app subset)' },
  { label: 'nn', type: 'namespace', detail: 'torch.nn' },
  { label: 'F', type: 'namespace', detail: 'torch.nn.functional' },
  { label: 'lab', type: 'namespace', detail: 'show / plot tensors' },
]

/** Which supported-API list completes after `target.` (e.g. `torch.nn` → torch.nn.*). */
export function namespaceFor(target: string): Namespace {
  switch (target) {
    case 'torch':
      return 'torch'
    case 'torch.nn':
    case 'nn':
      return 'torch.nn'
    case 'torch.nn.functional':
    case 'nn.functional':
    case 'F':
      return 'torch.nn.functional'
    case 'lab':
      return 'lab'
    default:
      return 'Tensor'
  }
}

/**
 * `/([A-Za-z_][\w.]*|[)\]])\.(\w*)$/.exec(text)` as `[head, member]`. The member holds no dot, so
 * the dot is the last one; the head is the word-and-dot run before it from its first letter or
 * underscore, or a single closing bracket.
 */
export function matchDottedMember(text: string): [string, string] | null {
  const dot = text.lastIndexOf('.')
  if (dot <= 0) return null
  const member = text.slice(dot + 1)
  if (!/^\w*$/u.test(member)) return null
  const before = text[dot - 1] ?? ''
  if (before === ')' || before === ']') return [before, member]
  let start = dot
  while (start > 0 && /[\w.]/u.test(text[start - 1] ?? '')) start -= 1
  for (let at = start; at < dot; at += 1) {
    if (/[A-Za-z_]/u.test(text[at] ?? '')) return [text.slice(at, dot), member]
  }
  return null
}

/** The CodeMirror completion source. Returns null inside comments and strings. */
export function learnPythonCompletionSource(context: CompletionContext): CompletionResult | null {
  const line = context.state.doc.lineAt(context.pos)
  const before = line.text.slice(0, context.pos - line.from)
  if (insideCommentOrString(before)) return null

  const dotted = matchDottedMember(before)
  if (dotted) {
    const [head, member] = dotted
    const target = head === ')' || head === ']' ? '' : head
    return {
      from: context.pos - member.length,
      options: OPTIONS[namespaceFor(target)],
      validFor: /^\w*$/,
    }
  }

  const word = context.matchBefore(/\w*/)
  if (!word || (word.from === word.to && !context.explicit) || /^\d/.test(word.text)) return null
  return { from: word.from, options: ROOTS, validFor: /^\w*$/ }
}

function insideCommentOrString(textBeforeCursor: string): boolean {
  let quote: string | null = null
  for (let i = 0; i < textBeforeCursor.length; i += 1) {
    const ch = textBeforeCursor[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
    } else if (ch === '#') {
      return true
    } else if (ch === '"' || ch === "'") {
      quote = ch
    }
  }
  return quote !== null
}

/** The notebook editor's completion extension: only this source (no generic word completion). */
export const learnPythonCompletion: Extension = autocompletion({ override: [learnPythonCompletionSource], icons: false })
