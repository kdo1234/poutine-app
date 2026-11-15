import { useInsertionEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import { Briefcase, Building2, Mail, Phone } from 'lucide-react'
import { generatedObjectSchemas } from '../domain/poutineRules'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { personManagedFields } from '../domain/peopleDirectoryMapping'
import { personContactPatch, personWithPrimaryEmail } from '../domain/personContactEdit'
import { normalizeEmail } from '../domain/personEmail'
import { personEmails } from '../domain/personRecord'
import type { PersonRecord } from '../domain/types'
import type { PeopleDirectoryStatus } from '../app/peopleDirectoryLookupTypes'
import { registerPendingEditorCommit } from '../app/pendingEditorCommits'
import { trackPendingSave } from '../app/pendingSaves'
import { cx } from '../app/uiText'
import { Pill } from './FormAtoms'
import { SchemaFieldInput } from './SchemaFieldInput'
import { TextButton } from './TextButton'
import { nowDate } from '../domain/dateKeys'

export type PersonContactFieldsProps = {
  /** The saved person; undefined while the person is not saved yet. */
  person: PersonRecord | undefined
  /** The vault the person is in: the key its pending typed text is flushed under. */
  vaultPath: string
  disabled: boolean
  /** People directory lookup status for this person (per vault). */
  status: PeopleDirectoryStatus | null
  otherPeopleWithSameName: number
  /** People that share one of this person's saved addresses (never a placeholder or role
   *  address, FR70): suggestions only, merged only when the user picks Merge (FR69). */
  possibleDuplicates: ReadonlyArray<{ personId: string; name: string; email: string }>
  /** Runs the manual merge (its own confirm and provenance note) with that person. */
  onMergeDuplicate: (personId: string) => void
  onSave: (next: PersonRecord, previous: PersonRecord) => Promise<boolean>
  /** An email was entered and saved — the People directory trigger. */
  onEmailEntered: (personId: string, email: string) => void
  /** Consent to send addresses to the directory's origin, then retry. */
  onAllowDirectory: (origin: string, email: string) => void
  onDetach: () => void
  now?: () => string
  /** Pause after typing before a valid email is saved. */
  emailCommitDelayMs?: number
}

const personFields = generatedObjectSchemas.person.fields

function contactField(key: string, label: string): ObjectFieldSchema {
  const field = personFields.find((candidate) => candidate.key === key)
  if (!field) throw new Error(`Person schema has no ${key} field.`)
  return { ...field, label, ui: { ...field.ui, control: 'text', placeholder: label } }
}

const emailField = contactField('primaryEmail', 'Email')
const organizationField = contactField('organization', 'Organization')
const jobTitleField = contactField('jobTitle', 'Title')
const phoneField = contactField('phones', 'Phone')

function hostOf(origin: string | undefined) {
  if (!origin) return 'the directory'
  try {
    return new URL(origin).host
  } catch {
    // best-effort: an origin that is not a URL is described as the directory
    return 'the directory'
  }
}

function statusLine(status: PeopleDirectoryStatus | null): { text: string; error: boolean } | null {
  if (!status) return null
  const host = hostOf(status.origin)
  switch (status.state) {
    case 'looking-up': return { text: `Looking up ${status.email} in ${host}…`, error: false }
    case 'updated': return { text: `Updated from ${host}.`, error: false }
    case 'unchanged': return null
    case 'not-found': return { text: `${host} has no entry for ${status.email}.`, error: false }
    case 'failed': return { text: status.message, error: true }
  }
}

/**
 * The person panel's contact fields (PHASES-1-9-PLAN.md H2): email,
 * organization, title and phone, each saved when committed. Typing a valid
 * email saves it after a short pause and asks the People directory — the
 * only lookup trigger in the panel. Fields the directory manages are
 * read-only with a source badge ("Detach" makes them local again); a failed
 * or empty lookup leaves everything editable. Same-name people and a shared
 * email are allowed and only noted.
 */
export function PersonContactFields({
  person,
  vaultPath,
  disabled,
  status,
  otherPeopleWithSameName,
  possibleDuplicates,
  onMergeDuplicate,
  onSave,
  onEmailEntered,
  onAllowDirectory,
  onDetach,
  now = () => nowDate().toISOString(),
  emailCommitDelayMs = 700,
}: PersonContactFieldsProps): ReactNode {
  const savedEmail = person ? personEmails(person)[0] ?? '' : ''
  const [emailDraft, setEmailDraft] = useState(savedEmail)
  const [emailError, setEmailError] = useState('')
  const [contactDraft, setContactDraft] = useState<{ organization?: string; jobTitle?: string; phones?: string }>({})
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestPerson = useRef(person)
  useInsertionEffect(() => { latestPerson.current = person })

  // A saved change (lookup, sync, another panel) replaces what is shown.
  const [shownEmail, setShownEmail] = useState(savedEmail)
  if (shownEmail !== savedEmail) {
    setShownEmail(savedEmail)
    setEmailDraft(savedEmail)
    setEmailError('')
  }
  useEffect(() => () => {
    if (commitTimer.current) clearTimeout(commitTimer.current)
  }, [])

  // What is typed and not committed yet, for the flush a close, a quit, a vault switch and a sync make (pendingEditorCommits.ts).
  const pendingRef = useRef({ contactDraft, emailDraft, savedEmail })
  const commitPending = async () => {
    let current = latestPerson.current
    if (!current) return
    const { contactDraft: contact, emailDraft: email } = pendingRef.current
    if (commitTimer.current) clearTimeout(commitTimer.current)
    commitTimer.current = null
    if (Object.keys(contact).length > 0) {
      const patch = personContactPatch(current, contact, now())
      if (patch.changed) {
        if (!(await onSave(patch.person, current))) return
        current = patch.person
      }
      setContactDraft({})
    }
    const edit = personWithPrimaryEmail(current, email, now())
    if (edit.ok && edit.changed && await onSave(edit.person, current) && edit.email) onEmailEntered(current.id, edit.email)
  }
  const commitPendingRef = useRef(commitPending)
  // Kept current after each render, so the registered flush reads what is typed now.
  useEffect(() => {
    pendingRef.current = { contactDraft, emailDraft, savedEmail }
    commitPendingRef.current = commitPending
  })
  useEffect(() => {
    if (!person?.id) return undefined
    return registerPendingEditorCommit(vaultPath, person.id, () => {
      const { contactDraft: contact, emailDraft: email, savedEmail: saved } = pendingRef.current
      if (Object.keys(contact).length === 0 && email.trim() === saved) return false
      // The save runs on its own and is waited for by quit and sync (trackPendingSave); it returns false so the close does not also run the panel's name save beside it.
      void trackPendingSave(commitPendingRef.current())
      return false
    })
  }, [person?.id, vaultPath])

  const managed = personManagedFields(person)
  const locked = disabled || !person

  const commitEmail = async (value: string) => {
    if (commitTimer.current) clearTimeout(commitTimer.current)
    commitTimer.current = null
    const current = latestPerson.current
    if (!current) return
    const edit = personWithPrimaryEmail(current, value, now())
    if (!edit.ok) {
      setEmailError('Not a valid email address.')
      return
    }
    setEmailError('')
    if (!edit.changed) return
    if (await onSave(edit.person, current) && edit.email) onEmailEntered(current.id, edit.email)
  }

  const commitContact = async (key: 'organization' | 'jobTitle' | 'phones', value: string) => {
    const current = latestPerson.current
    if (!current) return
    const patch = personContactPatch(current, { [key]: value }, now())
    // A save that is refused leaves the typed text in the field (it was deleted before).
    if (patch.changed && !(await onSave(patch.person, current))) return
    setContactDraft((draft) => {
      const next = { ...draft }
      delete next[key]
      return next
    })
  }

  const contactValue = (key: 'organization' | 'jobTitle' | 'phones') => {
    if (contactDraft[key] !== undefined) return contactDraft[key]
    if (key === 'phones') return (person?.phones ?? []).join(', ')
    return person?.[key] ?? ''
  }

  const renderContact = (key: 'organization' | 'jobTitle' | 'phones', field: ObjectFieldSchema, icon: ReactNode) => (
    <SchemaFieldInput
      field={field}
      value={contactValue(key)}
      disabled={locked || managed.has(key)}
      icon={icon}
      onChange={(next) => setContactDraft((draft) => ({ ...draft, [key]: String(next) }))}
      onBlur={(next) => void commitContact(key, String(next))}
    />
  )

  const fullName = [person?.firstName, person?.lastName].filter(Boolean).join(' ')
  const line = statusLine(status)
  const external = person?.external
  const showBadge = managed.size > 0

  return (
    <>
      <SchemaFieldInput
        field={emailField}
        value={emailDraft}
        disabled={locked}
        invalid={Boolean(emailError)}
        error={emailError}
        icon={<Mail size={15} aria-hidden="true" />}
        onChange={(next) => {
          const value = String(next)
          setEmailDraft(value)
          setEmailError('')
          if (commitTimer.current) clearTimeout(commitTimer.current)
          commitTimer.current = null
          const email = normalizeEmail(value)
          if (email && email !== savedEmail) {
            commitTimer.current = setTimeout(() => void commitEmail(value), emailCommitDelayMs)
          }
        }}
        onBlur={(next) => void commitEmail(String(next))}
      />
      {renderContact('organization', organizationField, <Building2 size={15} aria-hidden="true" />)}
      {renderContact('jobTitle', jobTitleField, <Briefcase size={15} aria-hidden="true" />)}
      {renderContact('phones', phoneField, <Phone size={15} aria-hidden="true" />)}
      {showBadge ? (
        <div className="person-contact-note person-contact-source">
          <Pill title={external?.fetchedAt ? `Fetched ${external.fetchedAt}` : undefined}>From {hostOf(typeof external?.origin === 'string' ? external.origin : undefined)}</Pill>
          <small>Name and fields from the directory are read-only.</small>
          <TextButton variant="subtle" disabled={locked} onClick={onDetach}>Detach</TextButton>
        </div>
      ) : null}
      {line ? (
        <div className={cx('person-contact-note', line.error && 'is-error')} role="status">
          <small>{line.text}</small>
          {status?.state === 'failed' && status.reason === 'consent-required' && status.origin ? (
            <TextButton variant="subtle" onClick={() => onAllowDirectory(status.origin!, status.email)}>
              Allow lookups at {hostOf(status.origin)}
            </TextButton>
          ) : null}
        </div>
      ) : null}
      {possibleDuplicates.map((duplicate) => (
        <div key={`${duplicate.personId}:${duplicate.email}`} className="person-contact-note is-warning" role="note">
          <small>{duplicate.name} also has {duplicate.email}: possibly the same person.</small>
          <TextButton variant="subtle" disabled={locked} onClick={() => onMergeDuplicate(duplicate.personId)}>Merge</TextButton>
        </div>
      ))}
      {otherPeopleWithSameName > 0 && fullName ? (
        <div className="person-contact-note is-warning">
          <small>
            {otherPeopleWithSameName === 1 ? 'Another person is' : `${otherPeopleWithSameName} other people are`} also named {fullName}
            {savedEmail ? '.' : ' — add an email to tell them apart.'}
          </small>
        </div>
      ) : null}
    </>
  )
}
