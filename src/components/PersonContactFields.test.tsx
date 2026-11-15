import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPendingEditorCommits } from '../app/pendingEditorCommits'
import { PersonContactFields, type PersonContactFieldsProps } from './PersonContactFields'
import type { PersonRecord } from '../domain/types'

const person: PersonRecord = {
  id: 'person_k3v9q2m7',
  firstName: 'Casey',
  lastName: 'Morgan',
  favorite: true,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
}

function renderFields(overrides: Partial<PersonContactFieldsProps> = {}) {
  const onSave = vi.fn(async () => true)
  const onEmailEntered = vi.fn()
  const onAllowDirectory = vi.fn()
  const onDetach = vi.fn()
  const props: PersonContactFieldsProps = {
    person,
    vaultPath: '/vault',
    disabled: false,
    status: null,
    otherPeopleWithSameName: 0,
    possibleDuplicates: [],
    onMergeDuplicate: vi.fn(),
    onSave,
    onEmailEntered,
    onAllowDirectory,
    onDetach,
    now: () => '2026-09-27T10:00:00.000Z',
    emailCommitDelayMs: 300,
    ...overrides,
  }
  const view = render(<PersonContactFields {...props} />)
  return { ...view, props, onSave, onEmailEntered, onAllowDirectory, onDetach }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('PersonContactFields', () => {
  it('saves a typed email after a pause and then asks the directory', async () => {
    vi.useFakeTimers()
    const { onSave, onEmailEntered } = renderFields()
    const input = screen.getByLabelText('Email')
    fireEvent.change(input, { target: { value: 'casey.m' } })
    fireEvent.change(input, { target: { value: 'Casey.Morgan@Example.com' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(299) })
    expect(onSave).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ emails: ['casey.morgan@example.com'], primaryEmail: 'casey.morgan@example.com', favorite: true }),
      person,
    )
    expect(onEmailEntered).toHaveBeenCalledWith(person.id, 'casey.morgan@example.com')
  })

  it('flags an invalid email on blur and saves nothing', async () => {
    const { onSave, onEmailEntered } = renderFields()
    const input = screen.getByLabelText('Email')
    fireEvent.change(input, { target: { value: 'casey@' } })
    await act(async () => { fireEvent.blur(input) })
    expect(screen.getByText('Not a valid email address.')).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
    expect(onEmailEntered).not.toHaveBeenCalled()
  })

  it('commits organization, title and phone on blur without a lookup', async () => {
    const { onSave, onEmailEntered } = renderFields()
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'Example Co' } })
    await act(async () => { fireEvent.blur(screen.getByLabelText('Organization')) })
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ organization: 'Example Co' }), person)
    expect(onEmailEntered).not.toHaveBeenCalled()
  })

  it('shows directory-managed fields read-only with a source badge and a detach action', () => {
    const managed: PersonRecord = {
      ...person,
      organization: 'Example Co',
      emails: ['casey.morgan@example.com'],
      primaryEmail: 'casey.morgan@example.com',
      external: { source: 'rest', fetchedAt: '2026-09-27T09:00:00.000Z', managedFields: ['firstName', 'lastName', 'organization'], origin: 'https://directory.example.com' },
    }
    const { onDetach } = renderFields({ person: managed })
    expect((screen.getByLabelText('Organization') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(false)
    expect((screen.getByLabelText('Email') as HTMLInputElement).disabled).toBe(false)
    expect(screen.getByText('From directory.example.com')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Detach' }))
    expect(onDetach).toHaveBeenCalled()
  })

  it('shows the lookup status, and a consent action naming the host', () => {
    const { rerender, props, onAllowDirectory } = renderFields({ status: { state: 'looking-up', email: 'casey.morgan@example.com', origin: 'https://directory.example.com' } })
    expect(screen.getByText('Looking up casey.morgan@example.com in directory.example.com…')).toBeTruthy()
    rerender(<PersonContactFields {...props} status={{ state: 'failed', email: 'casey.morgan@example.com', reason: 'consent-required', origin: 'https://directory.example.com', message: 'Allow this device to send email addresses to directory.example.com first.' }} />)
    expect(screen.getByText('Allow this device to send email addresses to directory.example.com first.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow lookups at directory.example.com' }))
    expect(onAllowDirectory).toHaveBeenCalledWith('https://directory.example.com', 'casey.morgan@example.com')
    rerender(<PersonContactFields {...props} status={{ state: 'not-found', email: 'casey.morgan@example.com', origin: 'https://directory.example.com' }} />)
    expect(screen.getByText('directory.example.com has no entry for casey.morgan@example.com.')).toBeTruthy()
  })

  it('warns (without blocking) about a same-name person, and suggests a shared address as a possible duplicate merged only on Merge', () => {
    const onMergeDuplicate = vi.fn()
    renderFields({
      person: { ...person, emails: ['casey@example.com'], primaryEmail: 'casey@example.com' },
      otherPeopleWithSameName: 1,
      possibleDuplicates: [{ personId: 'person_casey2', name: 'Casey M', email: 'casey@example.com' }],
      onMergeDuplicate,
    })
    expect(screen.getByText('Another person is also named Casey Morgan.')).toBeTruthy()
    expect(screen.getByText('Casey M also has casey@example.com: possibly the same person.')).toBeTruthy()
    expect(screen.queryByText(/merge into one person after the next sync/u)).toBeNull()
    expect(onMergeDuplicate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }))
    expect(onMergeDuplicate).toHaveBeenCalledWith('person_casey2')
  })

  it('asks for an email to tell same-name people apart', () => {
    renderFields({ otherPeopleWithSameName: 2 })
    expect(screen.getByText('2 other people are also named Casey Morgan — add an email to tell them apart.')).toBeTruthy()
  })

  it('stays disabled for a person that is not saved yet', () => {
    renderFields({ person: undefined })
    expect((screen.getByLabelText('Email') as HTMLInputElement).disabled).toBe(true)
  })

  it('a phone typed in the last field is saved by a flush (a close, a quit, a sync) without leaving the field (A3c)', async () => {
    const { onSave } = renderFields()
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '555-0300' } })
    expect(onSave).not.toHaveBeenCalled()
    await act(async () => { flushPendingEditorCommits([person.id]); await Promise.resolve() })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ phones: ['555-0300'] }), person)
  })

  it('a valid email typed within the pause is saved by a flush, and moving to it already saved the title (A3c)', async () => {
    const { onSave, onEmailEntered } = renderFields()
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Lead' } })
    // Changing the next field blurs the title field, which saves it (the existing blur commit).
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'casey@acme.test' } })
    await act(async () => { await Promise.resolve() })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenNthCalledWith(1, expect.objectContaining({ jobTitle: 'Lead' }), person)
    await act(async () => { flushPendingEditorCommits([person.id]); await Promise.resolve(); await Promise.resolve() })
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(onSave).toHaveBeenNthCalledWith(2, expect.objectContaining({ primaryEmail: 'casey@acme.test' }), person)
    expect(onEmailEntered).toHaveBeenCalledWith(person.id, 'casey@acme.test')
  })

  it('a refused save keeps the typed text in the field (A3c)', async () => {
    const onSave = vi.fn(async () => false)
    renderFields({ onSave })
    const phone = screen.getByLabelText('Phone')
    fireEvent.change(phone, { target: { value: '555-0400' } })
    fireEvent.blur(phone)
    await act(async () => { await Promise.resolve() })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Phone')).toHaveValue('555-0400')
  })
})
