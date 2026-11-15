import { parseQuickAdd, withoutResolvedMentions } from './quickAddTokens'
import { spokenQuickAddPhrases, withoutSpokenPhrases } from './spokenQuickAdd'

/**
 * A native quick capture's title (docs/quick-add-design.md, unit 7), read on iOS through the
 * JavaScriptCore bundle so the app and the capture processor share one reader. Two steps, so a
 * name resolves once: `captureQuickAddNames` lists the names the processor resolves through the
 * device index (typed @names; in a dictated capture, "for Maria" phrases too), and
 * `readCaptureQuickAdd` reads the first line with those answers, against the day the capture was
 * made. A resolved name becomes an assignee and leaves the title; `^project` and an unresolved
 * name stay as words (KIND-3).
 */

export type CaptureQuickAddRequest = {
  text: string
  /** The local day the capture was made (YYYY-MM-DD). */
  today: string
  /** A dictated capture: "tag x", "due Friday" and "for <Name>" phrases are read too. */
  spoken?: boolean
  /** Each name the processor resolved to one person, with that person's id. */
  people?: Readonly<Record<string, string>>
}

export type CaptureQuickAdd = { title: string; dueDate?: string; urgent: boolean; tags: string[]; assignees: string[] }

function localDay(key: string): Date {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(year ?? Number.NaN, (month ?? 1) - 1, day ?? 1)
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/u)[0] ?? ''
}

/** The names a capture's first line asks the processor to resolve. */
export function captureQuickAddNames(request: Pick<CaptureQuickAddRequest, 'text' | 'today' | 'spoken'>): string[] {
  let line = firstLine(request.text)
  const names: string[] = []
  if (request.spoken) {
    const spoken = spokenQuickAddPhrases(line)
    line = spoken.text
    names.push(...spoken.phrases.filter((phrase) => phrase.trigger === '@').map((phrase) => phrase.name))
  }
  names.push(...parseQuickAdd(line, { today: localDay(request.today) }).mentions)
  return [...new Set(names)]
}

/** The capture's task fields from its first line, with the names the processor resolved. */
export function readCaptureQuickAdd(request: CaptureQuickAddRequest): CaptureQuickAdd {
  const people = request.people ?? {}
  let line = firstLine(request.text)
  const assignees: string[] = []
  if (request.spoken) {
    const spoken = spokenQuickAddPhrases(line)
    const resolved = spoken.phrases.filter((phrase) => phrase.trigger === '@' && people[phrase.name])
    for (const phrase of resolved) {
      const person = people[phrase.name]
      if (person) assignees.push(person)
    }
    line = withoutSpokenPhrases(spoken.text, resolved)
  }
  const parsed = parseQuickAdd(line, { today: localDay(request.today), cutTags: true })
  const mentions = parsed.mentions.filter((name) => people[name])
  for (const name of mentions) {
    const person = people[name]
    if (person) assignees.push(person)
  }
  const title = withoutResolvedMentions(parsed.title, mentions)
  return {
    title: title || line,
    ...(parsed.dueDate ? { dueDate: parsed.dueDate } : {}),
    urgent: parsed.urgent,
    tags: parsed.tags,
    assignees: [...new Set(assignees)],
  }
}
