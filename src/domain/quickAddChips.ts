import type { InlineTaskScope } from './inlineTaskScope'
import type { ObjectKind } from './types'
import { quickCaptureRules } from './quickCaptureRules.generated'
import { quickAddTokenKey, type QuickAddParse } from './quickAddTokens'
import { trimTrailingAny } from './trailingTrim.ts'

/**
 * The quick-add field's model (docs/quick-add-design.md, unit 2), with no React: the `@`/`^`
 * query at the caret, the chips a parse and the picks show, and the scope a save merges.
 */

export type QuickAddTrigger = '@' | '^'

/** The `@` or `^` token the caret is in: `start` is the trigger's index, `end` the caret. */
export type QuickAddQuery = { trigger: QuickAddTrigger; start: number; end: number; query: string }

/**
 * A person or project picked from the popup: its id, never its name (KIND-3). `created`: the
 * popup's "Create …" row made the id; the save creates the record with that id and `label`.
 */
export type QuickAddPick = { trigger: QuickAddTrigger; id: string; label: string; created?: boolean }

/** The kind a trigger picks (quick-capture.yaml `quickAddTriggers`). */
export function quickAddTriggerKind(trigger: QuickAddTrigger): ObjectKind {
  return quickCaptureRules.quickAddTriggers[trigger]
}

/** The `*` the caret is right after (at the start or after a space), for the date picker. */
export function quickAddDateMarkAt(text: string, caret: number): number | null {
  const before = text.slice(0, caret)
  return /(?:^|\s)\*$/u.test(before) ? caret - 1 : null
}

type QuickAddChipKind = 'date' | 'urgency' | 'person' | 'project' | 'tag'

export type QuickAddChip = {
  /** A pick's `pick:<kind>:<id>`, or a parsed token's `quickAddTokenKey`. */
  key: string
  kind: QuickAddChipKind
  label: string
  /** The pick a picked chip shows; absent on a chip read from the text. */
  pick?: QuickAddPick
}

// After a trigger: one word, or two once the first is typed ("@maria lo" finds Maria Lopez).
const queryPattern = /(?:^|[\s(])([@^])((?:[^\s@^#!*]+(?: [^\s@^#!*]*)?)?)$/u

/** The `@` or `^` query that ends at `caret`, or null when the caret is not in one. */
export function quickAddQueryAt(text: string, caret: number): QuickAddQuery | null {
  const match = queryPattern.exec(text.slice(0, caret))
  if (!match || match.index === undefined) return null
  const trigger = match[1] as QuickAddTrigger
  const query = match[2] ?? ''
  const start = caret - query.length - 1
  return { trigger, start, end: caret, query }
}

/** The `[[` link query the caret ends (anything typed after `[[` on the line), for the object link popup. */
export function quickAddLinkQueryAt(text: string, caret: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret)
  const open = before.indexOf('[[', Math.max(before.lastIndexOf(']'), before.lastIndexOf('\n')) + 1)
  if (open < 0) return null
  return { start: open, end: caret, query: before.slice(open + 2) }
}

/** The `#tag` the caret is in (letters typed so far, maybe none), for the tags-in-use popup. */
export function quickAddTagQueryAt(text: string, caret: number): { start: number; end: number; query: string } | null {
  const match = /(?:^|[\s(])#((?:\p{L}[\p{L}\p{N}_/-]*)?)$/u.exec(text.slice(0, caret))
  if (!match) return null
  const query = match[1] ?? ''
  return { start: caret - query.length - 1, end: caret, query }
}

/** The text with a chosen query cut out, and where the caret goes. */
export function withoutQuery(text: string, query: Pick<QuickAddQuery, 'start' | 'end'>): { text: string; caret: number } {
  const before = trimTrailingAny(text.slice(0, query.start), ' \t')
  const after = text.slice(query.end).replace(/^[ \t]+/u, '')
  const joiner = before && after ? ' ' : ''
  return { text: `${before}${joiner}${after}`, caret: before.length + joiner.length }
}

/** The chips under the field: picks first, then what the save will read from the text. */
export function quickAddChips(parse: QuickAddParse, picks: readonly QuickAddPick[]): QuickAddChip[] {
  const chips: QuickAddChip[] = picks.map((pick) => ({ key: `pick:${pick.trigger}:${pick.id}`, kind: pick.trigger === '@' ? 'person' : 'project', label: pick.label, pick }))
  let dated = false
  for (const token of parse.tokens) {
    // One due date: a later date word is cut from the title but is not the date.
    if (token.kind === 'date' && dated) continue
    if (token.kind === 'project') continue
    const key = quickAddTokenKey(token)
    if (chips.some((chip) => chip.key === key)) continue
    if (token.kind === 'date') dated = true
    chips.push({ key, kind: token.kind, label: token.kind === 'urgency' ? 'Urgent' : token.kind === 'tag' ? `#${token.value}` : token.text })
  }
  return chips
}

/** What a chip says to assistive tech (UI-5): its role, then its label. */
export function quickAddChipDescription(chip: Pick<QuickAddChip, 'kind' | 'label'>): string {
  if (chip.kind === 'date') return `Due ${chip.label}`
  if (chip.kind === 'urgency') return 'Urgent'
  if (chip.kind === 'tag') return `Tag ${chip.label.slice(1)}`
  return `${chip.kind === 'person' ? 'Assignee' : 'Project'} ${chip.label}`
}

/**
 * The scope a quick-add save uses: the row's own scope with the chips on top. A picked project
 * or a read date replaces the row's; picked and resolved people join the row's; urgency is
 * set by either.
 */
export function quickAddTaskScope(
  base: InlineTaskScope,
  parse: Pick<QuickAddParse, 'dueDate' | 'urgent'> & Partial<Pick<QuickAddParse, 'tags'>>,
  picks: readonly QuickAddPick[],
  resolvedPeople: readonly string[] = [],
): InlineTaskScope {
  const project = picks.filter((pick) => pick.trigger === '^').at(-1)
  const people = picks.filter((pick) => pick.trigger === '@').map((pick) => pick.id)
  const assignees = [...new Set([...(base.assignees ?? []), ...people, ...resolvedPeople])]
  return {
    ...base,
    ...(project ? { projectId: project.id } : {}),
    ...(parse.dueDate ? { dueDate: parse.dueDate } : {}),
    ...(parse.urgent ? { urgent: true } : {}),
    ...(assignees.length > 0 ? { assignees } : {}),
    ...(parse.tags?.length ? { tags: [...new Set([...(base.tags ?? []), ...parse.tags])] } : {}),
  }
}

/** True when a task saved with `merged` falls outside the list whose own scope is `base`. */
export function quickAddLeavesList(base: InlineTaskScope, merged: InlineTaskScope): boolean {
  if (base.projectId && merged.projectId !== base.projectId) return true
  if (base.dueDate && merged.dueDate !== base.dueDate) return true
  return false
}
