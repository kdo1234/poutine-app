// The people context AI extraction and scheduled prompts see
// (`query_people`; people-email-keyed.md §1.10 "AI people context is
// broken"). It lists the people a text actually mentions — by name in any
// script (accent-folded, whole words, never substrings) or by email address —
// plus the current user, with `name <email>` so the model can tell same-name
// people apart. An empty query lists everyone (scheduled prompts have no
// input text). Returned ids are the only ones a model may assign; callers
// validate model output against the vault (validateSuggestionAssignees).
import { normalizeEmail } from './personEmail'
import { candidateFullName, foldPersonText } from './personResolver'

export type PeopleContextPerson = {
  id: string
  firstName: string
  lastName?: string
  emails?: readonly string[]
  favorite?: boolean
}

export type PeopleContextItem = {
  id: string
  firstName: string
  name: string
  email?: string
  isCurrentUser?: true
}

export const peopleContextDescription = 'People mentioned in the input (matched by name or email, as whole words) plus the current user; an empty query lists everyone. Assign tasks with items[].id only.'
/** How many mentioned people (besides the current user) and how many people of an empty
 *  query `query_people` lists; the read model pages them the same way (personIndex.ts). */
export const peopleContextMentionedLimit = 25
export const peopleContextEveryoneLimit = 50
const mentionedLimit = peopleContextMentionedLimit
const everyoneLimit = peopleContextEveryoneLimit
const addressRunPattern = /[^\s<>()[\]{}"',;:]+/gu

/**
 * The address-like runs of `text`: the same matches as
 * `/[^\s<>()[\]{}"',;:]+@[^\s<>()[\]{}"',;:]+\.[^\s<>()[\]{}"',;:]+/gu`, whose classes all overlap on `@` and `.`.
 * A match never crosses a delimiter and always runs to the end of its run, so a run is one when
 * an `@` after its first character is followed, two or more characters on, by a `.` that is not its last character.
 */
function emailRuns(text: string): Array<{ start: number; end: number }> {
  const runs: Array<{ start: number; end: number }> = []
  for (const run of text.matchAll(addressRunPattern)) {
    const value = run[0]
    const at = value.indexOf('@', 1)
    if (at >= 0 && value.slice(at + 2, -1).includes('.')) runs.push({ start: run.index, end: run.index + value.length })
  }
  return runs
}

export function peopleContextForText(people: readonly PeopleContextPerson[], query: string, currentUserId: string) {
  const text = String(query ?? '').trim()
  const currentUser = people.find((person) => person.id === currentUserId)
  const alias = text.toLowerCase()
  const byName = (left: PeopleContextPerson, right: PeopleContextPerson) => {
    const a = foldPersonText(candidateFullName(left))
    const b = foldPersonText(candidateFullName(right))
    return a === b ? (left.id < right.id ? -1 : 1) : a < b ? -1 : 1
  }
  let listed: PeopleContextPerson[]
  if (alias === 'me' || alias === 'i') {
    listed = currentUser ? [currentUser] : []
  } else if (!text) {
    const others = people.filter((person) => person.id !== currentUserId)
      .sort((left, right) => Number(right.favorite === true) - Number(left.favorite === true) || byName(left, right))
    listed = [...(currentUser ? [currentUser] : []), ...others].slice(0, everyoneLimit)
  } else {
    const mentioned = mentionedPeople(people, text).filter((person) => person.id !== currentUserId).sort(byName)
    listed = [...(currentUser ? [currentUser] : []), ...mentioned.slice(0, mentionedLimit)]
  }
  return {
    description: peopleContextDescription,
    fallbackUsed: false,
    items: listed.map((person) => contextItem(person, person.id === currentUserId)),
  }
}

/** The addresses and folded words a text mentions people by (`query_people`); the read
 *  model looks them up in its person name words and email index (personIndex.ts). */
function replaceRuns(text: string, runs: Array<{ start: number; end: number }>, replacement: string): string {
  let out = ''
  let copied = 0
  for (const run of runs) {
    out += text.slice(copied, run.start) + replacement
    copied = run.end
  }
  return out + text.slice(copied)
}

export function peopleMentionKeys(text: string): { emails: string[]; words: string[] } {
  const emails = [...new Set(emailRuns(text).map((run) => normalizeEmail(text.slice(run.start, run.end))).filter(Boolean))]
  const words = [...new Set(foldPersonText(replaceRuns(text, emailRuns(text), ' ')).split(/[^\p{L}\p{N}]+/u).filter(Boolean))]
  return { emails, words }
}

/** A person's folded name words a mention matches (whole words of 2+ characters); the
 *  read model indexes the same words (personIndex.ts). */
export function personNameWords(person: Pick<PeopleContextPerson, 'firstName' | 'lastName'>) {
  return [person.firstName, person.lastName ?? '']
    .map(foldPersonText)
    .flatMap((part) => part.split(/[^\p{L}\p{N}]+/u))
    .filter((word) => word.length >= 2)
}

function mentionedPeople(people: readonly PeopleContextPerson[], text: string) {
  const keys = peopleMentionKeys(text)
  const emails = new Set(keys.emails)
  const words = new Set(keys.words)
  return people.filter((person) => {
    if ((person.emails ?? []).some((email) => emails.has(normalizeEmail(email)))) return true
    return personNameWords(person).some((word) => words.has(word))
  })
}

function contextItem(person: PeopleContextPerson, isCurrentUser: boolean): PeopleContextItem {
  const email = person.emails?.[0]
  return {
    id: person.id,
    firstName: person.firstName,
    name: candidateFullName(person) || person.id,
    ...(email ? { email } : {}),
    ...(isCurrentUser ? { isCurrentUser: true as const } : {}),
  }
}
