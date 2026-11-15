// Local edits of a person's contact fields from the person panel (email,
// organization, title, phones). Fields a People directory manages are never
// overwritten here (people-email-keyed.md §2.5: blocked in the UI, and this
// is the model-level guard).
import { deepEqual } from './deepEqual'
import { normalizeEmail } from './personEmail'
import { personEmails } from './personRecord'
import { personManagedFields } from './peopleDirectoryMapping'
import type { PersonRecord } from './types'

export type PrimaryEmailEdit =
  | { ok: true; changed: boolean; email: string; person: PersonRecord }
  | { ok: false }

/** Sets (or, with an empty value, clears) the primary email: the old primary
 *  is replaced, other addresses stay. */
export function personWithPrimaryEmail(person: PersonRecord, rawEmail: string, now: string): PrimaryEmailEdit {
  const trimmed = rawEmail.trim()
  const email = normalizeEmail(trimmed)
  if (trimmed && !email) return { ok: false }
  const current = personEmails(person)
  const oldPrimary = current[0] ?? ''
  if (email === oldPrimary) return { ok: true, changed: false, email, person }
  const others = current.filter((address) => address !== oldPrimary && address !== email)
  const emails = email ? [email, ...others] : others
  const next: PersonRecord = { ...person, updatedAt: now }
  delete next.emails
  delete next.primaryEmail
  if (emails.length > 0) {
    next.emails = emails
    next.primaryEmail = emails[0]
  }
  return { ok: true, changed: true, email, person: next }
}

export type PersonContactDraft = { organization?: string; jobTitle?: string; phones?: string }

function splitPhones(value: string) {
  return [...new Set(value.split(/[,\n]/u).map((phone) => phone.trim()).filter(Boolean))]
}

/** Applies edited contact fields; managed fields and unchanged values are skipped. */
export function personContactPatch(person: PersonRecord, draft: PersonContactDraft, now: string): { changed: boolean; person: PersonRecord } {
  const managed = personManagedFields(person)
  const next: PersonRecord = { ...person }
  let changed = false
  for (const key of ['organization', 'jobTitle'] as const) {
    const value = draft[key]
    if (value === undefined || managed.has(key)) continue
    const trimmed = value.trim()
    if (trimmed === (person[key] ?? '')) continue
    changed = true
    if (trimmed) next[key] = trimmed
    else delete next[key]
  }
  if (draft.phones !== undefined && !managed.has('phones')) {
    const phones = splitPhones(draft.phones)
    if (!deepEqual(phones, person.phones ?? [])) {
      changed = true
      if (phones.length > 0) next.phones = phones
      else delete next.phones
    }
  }
  return changed ? { changed, person: { ...next, updatedAt: now } } : { changed, person }
}
