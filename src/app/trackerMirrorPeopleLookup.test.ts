import { recordWithDefaults } from '../domain/newRecord'
// @vitest-environment node
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerPeopleDirectoryIpc } from '../../electron/peopleDirectoryIpc'
import { memorySecretStore } from '../../electron/testFixtures/memorySecretStore'
import { createMirrorPeoplePort, mirrorPersonLookupFromDirectory } from '../domain/trackerMirror/mirrorPorts'
import { parsePeopleDirectoryConfig, serializePeopleDirectoryConfig, type PeopleDirectoryConfig } from '../domain/peopleDirectoryConfig'
import { personDirectoryFromCandidates } from '../domain/personResolver'
import type { PersonRecord } from '../domain/types'
import { createPeopleDirectoryClient } from '../services/peopleDirectory'
import type { PeopleDirectoryLookupRequest, PeopleDirectoryLookupResponse } from '../domain/peopleDirectoryWire'
import { createPeopleDirectoryLookupCoordinator } from './peopleDirectoryLookupCoordinator'
import type { PeopleDirectoryLookupDeps } from './peopleDirectoryLookupTypes'

/**
 * Integration test for J1's second seam (docs/tracker-mirror.md "People and
 * teams"): a person the mirror creates from a tracker email triggers H2's
 * People directory lookup, against a LOCAL mock HTTP server — never a real
 * service (same discipline as tests/electron/people-directory.e2e.ts and
 * electron/peopleDirectoryIpc.test.ts).
 *
 * The lookup coordinator is built directly (as peopleDirectoryLookupCoordinator.test.ts
 * does) instead of through the app's platformApi-backed singleton, which
 * this Vitest environment has none of; the main-process IPC handler
 * (electron/peopleDirectoryIpc.ts) is exercised for real via a captured
 * handler, so the whole renderer -> main -> HTTP path runs, just without
 * Electron's IPC transport itself.
 */

type Handler = (event: unknown, ...args: unknown[]) => unknown


async function mockDirectory() {
  const hits: string[] = []
  const server: Server = createServer((request, response) => {
    hits.push(request.url ?? '')
    const email = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('email')
    if (email !== 'bo@example.com') {
      response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}')
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: 'Bo Chen', org: 'Acme Robotics' }))
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    hits,
    origin,
    close: () => new Promise<void>((resolveClose) => { server.closeAllConnections(); server.close(() => resolveClose()) }),
  }
}

let directory: Awaited<ReturnType<typeof mockDirectory>>
let config: PeopleDirectoryConfig

beforeEach(async () => {
  directory = await mockDirectory()
  config = parsePeopleDirectoryConfig({
    enabled: true,
    urlTemplate: `${directory.origin}/people?email={email}`,
    mapping: { name: 'name', organization: 'org' },
  }).config
})

afterEach(async () => {
  await directory.close()
})

/** The coordinator + client + main-process IPC handler, wired the same way
 *  requestPeopleDirectoryLookup does in the real app, but pointed at a
 *  handler this test controls instead of platformApi(). */
function realH2Stack() {
  const handlers = new Map<string, Handler>()
  registerPeopleDirectoryIpc({ handle: (channel, listener) => handlers.set(channel, listener as never) }, memorySecretStore(), {
    readVaultConfig: async () => serializePeopleDirectoryConfig(config),
    consentedOrigins: async () => [directory.origin],
  })
  const lookupHandler = handlers.get('peopleDirectory:lookup')
  if (!lookupHandler) throw new Error('peopleDirectory:lookup was not registered.')
  const transport = (request: PeopleDirectoryLookupRequest) => Promise.resolve(lookupHandler(null, request) as Promise<PeopleDirectoryLookupResponse>).then((value) => value)
  const client = createPeopleDirectoryClient({ transport, consented: async () => true })
  return createPeopleDirectoryLookupCoordinator({
    client,
    loadConfig: async () => config,
  })
}

describe('tracker mirror -> H2 people directory lookup', () => {
  it('looks a mirror-created person up against the mock directory and fills their managed fields', async () => {
    const coordinator = realH2Stack()
    let stored: PersonRecord | null = null
    const deps: PeopleDirectoryLookupDeps = {
      vaultKey: 'vault_work',
      vaultRoot: '/vaults/work',
      loadPerson: async (id) => (stored?.id === id ? stored : null),
      savePerson: async (next) => { stored = next; return true },
    }
    const people = createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates([])),
      createPerson: async (person) => { stored = person },
      vaultId: 'vault_test',
      now: () => new Date('2026-09-27T10:00:00.000Z'),
      // The exact wiring trackerMirrorRuntime.ts installs: "a person created
      // from a tracker's email" triggers the lookup, immediately (no typing
      // debounce), never awaited by the mirror run itself.
      onPersonCreated: (personId, email) => coordinator.request({ personId, email, immediate: true }, deps),
    })

    const personId = await people.personForAssignee({ kind: 'person', email: 'bo@example.com', displayName: 'Bo Chen' })

    // Non-blocking: personForAssignee already resolved above, before the
    // directory lookup (queued via the coordinator's own 0ms "immediate"
    // timer, not run inline) has even started.
    expect(directory.hits).toEqual([])
    // Real timers here (unlike peopleDirectoryLookupCoordinator.test.ts's
    // fake ones): give the queued timer a turn before waiting it out.
    await new Promise((resolve) => setTimeout(resolve, 10))
    await coordinator.idle()

    expect(directory.hits).toEqual(['/people?email=bo%40example.com'])
    expect(stored).toMatchObject({ id: personId, organization: 'Acme Robotics' })
    expect((stored as PersonRecord | null)?.external?.managedFields).toEqual(expect.arrayContaining(['organization']))
  })

  it('never sends a lookup for a tracker email that resolves to an existing person', async () => {
    const coordinator = realH2Stack()
    const existing: PersonRecord = recordWithDefaults('person', {
      id: 'person_bo',
      firstName: 'Bo',
      lastName: '',
      emails: ['bo@example.com'],
      primaryEmail: 'bo@example.com',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    })
    const people = createMirrorPeoplePort({
      people: mirrorPersonLookupFromDirectory(() => personDirectoryFromCandidates([existing])),
      createPerson: () => Promise.reject(new Error('should not create a person that already exists')),
      vaultId: 'vault_test',
      now: () => new Date('2026-09-27T10:00:00.000Z'),
      onPersonCreated: (personId, email) => coordinator.request({ personId, email, immediate: true }, {
        vaultKey: 'vault_work',
        vaultRoot: '/vaults/work',
        loadPerson: async () => existing,
        savePerson: async () => true,
      }),
    })

    const personId = await people.personForAssignee({ kind: 'person', email: 'bo@example.com' })

    expect(personId).toBe('person_bo')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await coordinator.idle()
    expect(directory.hits).toEqual([])
  })
})
