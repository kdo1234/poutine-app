// "Possible duplicate" people (people-email-keyed.md §2.4.6 / §4, PHASES-1-9
// H2 migration). These are only suggestions: people are never merged
// automatically (FR69); the user accepts one through the manual merge
// (personMergePeople, which writes the provenance note). Placeholder and role
// addresses (none@, noreply@, team@ — isPlaceholderOrRoleEmail) never make a
// suggestion on their own (FR70):
// - same-email: one normalized address on several people;
// - same-mailbox: Gmail/Googlemail addresses that reach one mailbox
//   (dots and +tags folded — mailboxKey), but differ as addresses;
// - same-name-without-email: a person without any email (legacy or a
//   name-only mention) whose full name matches exactly ONE person that has an
//   email. Several candidates → no suggestion (never guess on a name).
import { candidateFullName, foldPersonText } from './personResolver'
import { compareCodePoints } from './compareCodePoints'
import { isPlaceholderOrRoleEmail, mailboxKey } from './personEmail'
import { personEmails } from './personRecord'
import type { PersonRecord } from './types'
import { pushToMapList } from './mapList'
import { uniqueSorted } from './uniqueSorted'

export type PersonDuplicateSuggestion = {
  reason: 'same-email' | 'same-mailbox' | 'same-name-without-email'
  /** The address, the mailbox key or the folded full name the group shares. */
  key: string
  personIds: string[]
}

export function personDuplicateSuggestions(people: readonly PersonRecord[]): PersonDuplicateSuggestion[] {
  const live = people.filter((person) => person.archived !== true)
  const suggestions: PersonDuplicateSuggestion[] = []

  const byEmail = new Map<string, Set<string>>()
  for (const person of live) {
    for (const email of personEmails(person)) {
      if (!isPlaceholderOrRoleEmail(email)) byEmail.set(email, (byEmail.get(email) ?? new Set<string>()).add(person.id))
    }
  }
  for (const [email, ids] of [...byEmail].sort(([a], [b]) => compareCodePoints(a, b))) {
    if (ids.size > 1) suggestions.push({ reason: 'same-email', key: email, personIds: [...ids].sort(compareCodePoints) })
  }

  const byMailbox = new Map<string, { ids: Set<string>; emails: Set<string> }>()
  for (const person of live) {
    for (const email of personEmails(person)) {
      const key = mailboxKey(email)
      if (!key || isPlaceholderOrRoleEmail(key)) continue
      const group = byMailbox.get(key) ?? { ids: new Set<string>(), emails: new Set<string>() }
      group.ids.add(person.id)
      group.emails.add(email)
      byMailbox.set(key, group)
    }
  }
  for (const [key, group] of [...byMailbox].sort(([a], [b]) => compareCodePoints(a, b))) {
    if (group.ids.size > 1 && group.emails.size > 1) suggestions.push({ reason: 'same-mailbox', key, personIds: [...group.ids].sort(compareCodePoints) })
  }

  const withEmailByName = new Map<string, string[]>()
  for (const person of live) {
    const name = foldPersonText(candidateFullName({ firstName: person.firstName, lastName: person.lastName ?? '' }))
    if (!name || personEmails(person).length === 0) continue
    pushToMapList(withEmailByName, name, person.id)
  }
  for (const person of live) {
    if (personEmails(person).length > 0) continue
    const name = foldPersonText(candidateFullName({ firstName: person.firstName, lastName: person.lastName ?? '' }))
    const matches = name ? withEmailByName.get(name) ?? [] : []
    const [only] = matches
    if (matches.length === 1 && only) suggestions.push({ reason: 'same-name-without-email', key: name, personIds: [only, person.id].sort(compareCodePoints) })
  }
  return suggestions
}

/** The other people that hold one of `emails` (a person's saved addresses), for the person
 *  panel's "Possible duplicate" suggestion. Placeholder and role addresses never count;
 *  `holders` answers who holds an address (null: unknown, so no suggestion). */
export function sharedEmailDuplicates(personId: string, emails: readonly string[], holders: (email: string) => readonly string[] | null): Array<{ email: string; personIds: string[] }> {
  return emails
    .filter((email) => !isPlaceholderOrRoleEmail(email))
    .map((email) => ({ email, personIds: uniqueSorted((holders(email) ?? []).filter((id) => id !== personId)) }))
    .filter((entry) => entry.personIds.length > 0)
}
