// Person contact-field rules (people-email-keyed.md §2.2 / §4): the email-keyed fields
// (emails, primaryEmail, phones, organization, jobTitle, mergedIds, [external]) are optional
// fields of `poutine.person.v1`, omitted when empty.
import { normalizeEmail, normalizeEmailList } from './personEmail'
import type { PersonRecord } from './types'
import type { RecordHooks } from './recordHooks'

/** Applies the contact-field invariants after the generic schema normalization:
 *  normalized + deduped emails, `primaryEmail ∈ emails` (a primary not in the
 *  list is added at the front; a missing primary becomes emails[0]), valid
 *  deduped `mergedIds` that never name the person itself, and an empty
 *  `[external]` table dropped. Empty optional fields are removed so a person
 *  without contact fields stays byte-identical. */
export function normalizePersonContactFields<T extends Record<string, unknown>>(record: T): T {
  const output: Record<string, unknown> = { ...record }
  const rawEmails = Array.isArray(output.emails) ? output.emails.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : []
  const emails = normalizeEmailList(rawEmails)
  // An address this build cannot read as an email stays in the file as written (it was not changed or guessed); personEmails() lists the readable ones only.
  const unreadable = [...new Set(rawEmails.filter((item) => !normalizeEmail(item)))]
  const rawPrimary = typeof output.primaryEmail === 'string' ? output.primaryEmail.trim() : ''
  const primary = normalizeEmail(rawPrimary)
  if (primary && !emails.includes(primary)) emails.unshift(primary)
  const allEmails = [...emails, ...unreadable]
  setOrDelete(output, 'emails', allEmails.length > 0 ? allEmails : undefined)
  setOrDelete(output, 'primaryEmail', primary || rawPrimary || emails[0] || undefined)
  const selfId = typeof output.id === 'string' ? output.id : ''
  const mergedIds = Array.isArray(output.mergedIds) ? [...new Set(output.mergedIds.map(String).filter((id) => id.trim() !== '' && id !== selfId))] : []
  setOrDelete(output, 'mergedIds', mergedIds.length > 0 ? mergedIds : undefined)
  for (const key of ['phones'] as const) {
    const values = Array.isArray(output[key]) ? [...new Set((output[key] as unknown[]).map(String).map((item) => item.trim()).filter(Boolean))] : []
    setOrDelete(output, key, values.length > 0 ? values : undefined)
  }
  for (const key of ['organization', 'jobTitle'] as const) {
    const value = typeof output[key] === 'string' ? (output[key]).trim() : ''
    setOrDelete(output, key, value || undefined)
  }
  const external = output.external
  setOrDelete(output, 'external', external && typeof external === 'object' && Object.keys(external).length > 0 ? external : undefined)
  return output as T
}

/** Every email the person answers to, primary first. */
export function personEmails(person: Pick<PersonRecord, 'emails' | 'primaryEmail'>): string[] {
  const emails = normalizeEmailList(person.emails ?? [])
  const primary = normalizeEmail(person.primaryEmail)
  return primary ? [primary, ...emails.filter((email) => email !== primary)] : emails
}

function setOrDelete(record: Record<string, unknown>, key: string, value: unknown) {
  if (value === undefined) delete record[key]
  else record[key] = value
}

export const personRecordHooks = { recordNormalize: normalizePersonContactFields } satisfies RecordHooks
