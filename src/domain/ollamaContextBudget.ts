import { chatToolTextCap } from './chatToolDefinitions'
import { untrustedDataPreamble, untrustedJson } from './untrustedBlock'
import { isRecord, isUnknownArray } from './unknownText'

/**
 * The per-turn context budget of an Ollama chat (AI3, the Tier-1 fix; slot 74's context-budget
 * owner replaces it). One number, the chat's `num_ctx`, sizes everything: the reply and the
 * thread history get fixed reservations, and the system message (vault prompt, chat context,
 * tool catalog and the workspace context block) gets the rest. Whatever does not fit is cut
 * with a marker the model reads, never silently: Ollama itself drops the front of an
 * over-long prompt, which loses the system instructions first.
 */
export const ollamaChatNumCtx = 8192
const ollamaChatReplyReserveTokens = 1024
const ollamaChatHistoryReserveTokens = 2048
const charactersPerToken = 4

/** The system message's budget in characters for a chat with `numCtx` tokens of context. */
export function ollamaSystemBudgetCharacters(numCtx: number = ollamaChatNumCtx): number {
  return Math.max(0, numCtx - ollamaChatReplyReserveTokens - ollamaChatHistoryReserveTokens) * charactersPerToken
}

/**
 * A context object's long text (a note body, a transcript, a page's readable text) at the same
 * cap and page shape as the chat tools' results: the first `cap` characters, then how many more
 * there are and that read_object pages through them.
 */
export function capContextText(text: string, cap: number = chatToolTextCap): string {
  if (text.length <= cap) return text
  return `${text.slice(0, cap)}\n[${(text.length - cap).toLocaleString('en-US')} more characters. Call read_object for more.]`
}

export type WorkspaceContextSection = { name: string; value: unknown }

/**
 * A chat whose title is a slash command is the command the user typed, not a name.
 * The prompt keeps the row and drops that title.
 */
export function omitSlashCommandTitles(value: unknown): unknown {
  if (!isRecord(value)) return value
  const items = value.items
  if (!isUnknownArray(items)) return value
  let changed = false
  const next = items.map((item) => {
    if (!isRecord(item)) return item
    const title = item.title
    if (typeof title !== 'string' || !title.startsWith('/')) return item
    changed = true
    const copy = { ...item }
    delete copy.title
    return copy
  })
  return changed ? { ...value, items: next } : value
}

const workspaceContextName = 'poutine_workspace_context'

const sectionNamePattern = /^[A-Za-z_][A-Za-z0-9_.-]*$/u

function sectionTag(section: WorkspaceContextSection): string {
  if (!sectionNamePattern.test(section.name)) throw new Error('Untrusted block name is not a tag.')
  return `<${section.name}>\n${untrustedJson(section.value)}\n</${section.name}>`
}

function frameWorkspace(inner: string): string {
  return `${untrustedDataPreamble}\n<${workspaceContextName}>\n${inner}\n</${workspaceContextName}>`
}

/** The workspace dump as one user-role block. Section tags are ours; values cannot close them. */
export function workspaceContextMessage(sections: readonly WorkspaceContextSection[]): string {
  if (sections.length === 0) return ''
  return frameWorkspace(sections.map(sectionTag).join('\n'))
}

function leftOutLine(characters: number) {
  return `[Left out: ${characters.toLocaleString('en-US')} characters over this turn's context budget. Call the tool for the rest.]`
}

/** Shortest useful start of a section's JSON; below it the section is only the left-out line. */
const minimumSectionStart = 200

/** One section cut to `limit`, keeping its tags, or '' when even the left-out line does not fit. */
function trimmedTag(section: WorkspaceContextSection, limit: number): string {
  const rendered = sectionTag(section)
  if (rendered.length <= limit) return rendered
  const open = `<${section.name}>\n`
  const close = `\n</${section.name}>`
  const body = rendered.slice(open.length, rendered.length - close.length)
  const line = leftOutLine(body.length)
  const room = limit - open.length - close.length - line.length - 1
  if (room >= minimumSectionStart) {
    const kept = body.slice(0, room)
    return `${open}${kept}\n${leftOutLine(body.length - kept.length)}${close}`
  }
  const bare = `${open}${line}${close}`
  return bare.length <= limit ? bare : ''
}

/** Sections in order, each trimmed when it does not fit, inside one workspace block. */
function fitWorkspaceContext(sections: readonly WorkspaceContextSection[], limit: number): string {
  if (sections.length === 0 || limit <= 0) return ''
  const full = workspaceContextMessage(sections)
  if (full.length <= limit) return full
  let remaining = limit - frameWorkspace('').length
  if (remaining < 0) return ''
  const parts: string[] = []
  for (const section of sections) {
    const rendered = sectionTag(section)
    const cost = rendered.length + (parts.length > 0 ? 1 : 0)
    if (cost <= remaining) {
      parts.push(rendered)
      remaining -= cost
      continue
    }
    const gap = parts.length > 0 ? 1 : 0
    const trimmed = trimmedTag(section, remaining - gap)
    if (trimmed) {
      parts.push(trimmed)
      remaining -= trimmed.length + gap
    }
  }
  if (parts.length === 0) {
    const bare = frameWorkspace(leftOutLine(full.length))
    return bare.length <= limit ? bare : ''
  }
  const framed = frameWorkspace(parts.join('\n'))
  return framed.length <= limit ? framed : ''
}

/** Cuts `text` to `limit` characters with a marker saying so (an empty string when even the marker does not fit). */
function cutToBudget(text: string, limit: number): string {
  if (text.length <= limit) return text
  const marker = '\n[Shortened to fit this turn\'s context budget.]'
  return limit > marker.length ? `${text.slice(0, limit - marker.length)}${marker}` : ''
}

/**
 * The Ollama chat's system text and its user-role workspace block (AI3, X3). Together they
 * stay within `budgetCharacters`. Vault text is only in `context`, never in `system`. A section
 * that does not fit is cut with a line saying how much was left out.
 */
export function ollamaBudgetedSystemPrompt(head: readonly string[], sections: readonly WorkspaceContextSection[], budgetCharacters: number): { system: string; context: string } {
  const system = cutToBudget(head.filter(Boolean).join('\n\n'), budgetCharacters)
  const separator = system && sections.length > 0 ? 2 : 0
  const context = fitWorkspaceContext(sections, budgetCharacters - system.length - separator)
  return { system, context }
}
