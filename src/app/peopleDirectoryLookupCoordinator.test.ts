// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPeopleDirectoryLookupCoordinator, type PeopleDirectoryLookupDeps } from './peopleDirectoryLookupCoordinator'
import type { PeopleDirectoryStatus } from './peopleDirectoryLookupTypes'
import { parsePeopleDirectoryConfig } from '../domain/peopleDirectoryConfig'
import type { PeopleDirectoryOutcome } from '../services/peopleDirectory'
import type { PersonRecord } from '../domain/types'
import { at } from '../test/at';

const origin = 'https://directory.example.com'
const config = parsePeopleDirectoryConfig({ enabled: true, urlTemplate: `${origin}/people?email={email}` }).config

const casey: PersonRecord = {
  id: 'person_e_abcdefghijklmnop',
  firstName: 'casey.morgan',
  lastName: '',
  favorite: true,
  emails: ['casey.morgan@example.com'],
  primaryEmail: 'casey.morgan@example.com',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
}

function harness(outcome: PeopleDirectoryOutcome | (() => Promise<PeopleDirectoryOutcome>), options: { enabled?: boolean } = {}) {
  let stored: PersonRecord | null = { ...casey }
  const statuses: Array<[string, PeopleDirectoryStatus | null]> = []
  const lookup = vi.fn(async () => typeof outcome === 'function' ? outcome() : outcome)
  const saves: PersonRecord[] = []
  const coordinator = createPeopleDirectoryLookupCoordinator({
    client: { lookup },
    loadConfig: async () => ({ ...config, enabled: options.enabled ?? true }),
    now: () => '2026-09-27T10:00:00.000Z',
    debounceMs: 500,
    setStatus: (key, status) => statuses.push([key, status]),
  })
  const deps: PeopleDirectoryLookupDeps = {
    vaultKey: 'vault_work',
    vaultRoot: '/vaults/work',
    loadPerson: async (id) => (stored && stored.id === id ? stored : null),
    savePerson: async (next) => {
      saves.push(next)
      stored = next
      return true
    },
  }
  return { coordinator, deps, lookup, saves, statuses, setStored: (next: PersonRecord | null) => { stored = next } }
}

const found: PeopleDirectoryOutcome = { kind: 'found', origin, fields: { firstName: 'Casey', lastName: 'Morgan', organization: 'Example Co' }, mappingErrors: [] }

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('people directory lookup coordinator', () => {
  it('debounces typing in the email field into one lookup', async () => {
    const { coordinator, deps, lookup, saves, statuses } = harness(found)
    coordinator.request({ personId: casey.id, email: 'casey.m' }, deps)
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example' }, deps)
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com' }, deps)
    await vi.advanceTimersByTimeAsync(499)
    expect(lookup).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await coordinator.idle()
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ email: 'casey.morgan@example.com', vaultKey: 'vault_work' }))
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ firstName: 'Casey', lastName: 'Morgan', organization: 'Example Co', favorite: true, external: { source: 'rest', managedFields: ['firstName', 'lastName', 'organization'] } })
    expect(statuses.at(-1)).toEqual([`vault_work\n${casey.id}`, { state: 'updated', email: 'casey.morgan@example.com', origin }])
  })

  it('runs at once for a person added by email', async () => {
    const { coordinator, deps, lookup } = harness(found)
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    await coordinator.idle()
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a valid email or when the directory is off', async () => {
    const off = harness(found, { enabled: false })
    off.coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, off.deps)
    await vi.advanceTimersByTimeAsync(0)
    await off.coordinator.idle()
    expect(off.lookup).not.toHaveBeenCalled()
    expect(off.statuses.at(-1)?.[1]).toBeNull()
    const partial = harness(found)
    partial.coordinator.request({ personId: casey.id, email: 'casey@' }, partial.deps)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(partial.lookup).not.toHaveBeenCalled()
  })

  it('writes nothing when the answer changes nothing', async () => {
    const { coordinator, deps, saves, statuses } = harness(found)
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    await coordinator.idle()
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    await coordinator.idle()
    expect(saves).toHaveLength(1)
    expect(statuses.at(-1)?.[1]).toEqual({ state: 'unchanged', email: 'casey.morgan@example.com', origin })
  })

  it('a failed lookup leaves the person untouched and says why', async () => {
    const { coordinator, deps, saves, statuses } = harness({ kind: 'failed', reason: 'unauthorized', status: 401, origin, message: 'directory.example.com refused the lookup (401) — check the token saved on this device.' })
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    await coordinator.idle()
    expect(saves).toHaveLength(0)
    expect(statuses.at(-1)?.[1]).toEqual({ state: 'failed', email: 'casey.morgan@example.com', reason: 'unauthorized', origin, message: 'directory.example.com refused the lookup (401) — check the token saved on this device.' })
  })

  it('"no match" keeps a never-looked-up person as is', async () => {
    const { coordinator, deps, saves, statuses } = harness({ kind: 'not-found', origin })
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    await coordinator.idle()
    expect(saves).toHaveLength(0)
    expect(statuses.at(-1)?.[1]).toEqual({ state: 'not-found', email: 'casey.morgan@example.com', origin })
  })

  it('drops an answer for an email the person no longer has', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { coordinator, deps, saves, setStored } = harness(async () => { await gate; return found })
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    setStored({ ...casey, emails: ['taylor@example.com'], primaryEmail: 'taylor@example.com' })
    release()
    await coordinator.idle()
    expect(saves).toHaveLength(0)
  })

  it('a newer request for the same person supersedes an older answer', async () => {
    const answers: Array<() => void> = []
    const outcomes: PeopleDirectoryOutcome[] = [
      { kind: 'found', origin, fields: { organization: 'Old Co' }, mappingErrors: [] },
      { kind: 'found', origin, fields: { organization: 'New Co' }, mappingErrors: [] },
    ]
    const { coordinator, deps, saves } = harness(() => new Promise((resolve) => {
      const outcome = outcomes.shift()!
      answers.push(() => resolve(outcome))
    }))
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    coordinator.request({ personId: casey.id, email: 'casey.morgan@example.com', immediate: true }, deps)
    await vi.advanceTimersByTimeAsync(0)
    at(answers, 1)()
    at(answers, 0)()
    await coordinator.idle()
    expect(saves.map((person) => person.organization)).toEqual(['New Co'])
  })
})
