import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { CardRecord, NoteRecord, PersonRecord, WorkspaceObject } from '../domain/types'
import { createBlankCardRecord } from '../domain/cards'
import { createTestVault, seededNote, seededPerson } from '../test/testVaultFactory'
import { loadVaultFiles, saveWorkspaceObject } from './vault'
import { adoptDiskBasesForCleanObjects, clearObjectBases, recordObjectBase } from './vaultObjectBaseRevisions'
import { preferInAppVersionOnNextSave, reloadObjectFromDisk, saveObjectThroughBoundary } from './vaultSaveBoundary'
import { droppedFieldsConflictCopyPath, droppedFieldsConflictDevice, vaultSaveConflictEvent } from './localSaveConflictInbox'
import { VaultSaveConflictError, vaultSaveErrorText } from './vaultSaveErrors'
import { at } from '../test/at';

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  clearObjectBases()
})

/** Open the object the way a panel does (objectRepository → loadVaultFiles), which
 *  records the on-disk revision the in-app copy is based on. */
async function openInApp<T>(root: string, relativePath: string): Promise<T> {
  const result = await loadVaultFiles(root, [`${root}/${relativePath}`])
  expect(result.errors).toEqual([])
  return result.objects[0] as T
}

function readInbox(vault: ReturnType<typeof createTestVault>) {
  return JSON.parse(vault.readFile('.poutine/sync/conflict-inbox.json')) as Array<Record<string, unknown>>
}

/** A rejection of exactly `value`, a non-Error on purpose: the code under test must name it an unknown error. */
const rejectWith = (value: unknown): Promise<never> => vi.fn<() => Promise<never>>().mockRejectedValue(value)()

describe('vault save boundary', () => {
  it('unknown fields and tables on disk survive an in-app save', async () => {
    const vault = createTestVault({
      files: {
        'person/person_alex.toml': [
          'format = "poutine.person.v1"',
          'id = "person_alex"',
          'firstName = "Alex"',
          'lastName = "Smith"',
          'favorite = false',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          'emails = ["alex@example.com"]',
          '',
          '[external]',
          'source = "contacts"',
          '',
        ].join('\n'),
      },
    })
    vault.installElectronApi()
    const loaded = parseWorkspaceObjectForKind(vault.readFile('person/person_alex.toml'), 'person') as PersonRecord

    await saveWorkspaceObject(vault.root, 'person', { ...loaded, lastName: 'Smythe' })

    const onDisk = vault.readFile('person/person_alex.toml')
    expect(onDisk).toContain('lastName = "Smythe"')
    expect(onDisk).toContain('emails = ["alex@example.com"]')
    expect(onDisk).toContain('[external]\nsource = "contacts"')
  })

  it('a save writes the schema keys: unknown fields another writer added go to the inbox, whose Restore writes them back (SD5, D4)', async () => {
    const known = [
      'format = "poutine.person.v1"',
      'id = "person_alex"',
      'firstName = "Alex"',
      'lastName = "Smith"',
      'favorite = false',
      'createdAt = 2026-05-09T00:00:00.000Z',
      'updatedAt = 2026-05-09T00:00:00.000Z',
    ]
    const vault = createTestVault({
      files: { 'person/person_alex.toml': [...known, 'pronouns = "they"', '', '[extension]', 'origin = "plugin"', ''].join('\n') },
    })
    vault.installElectronApi()
    // The in-app copy predates the unknown field and table (parsed from the older file).
    const inApp = parseWorkspaceObjectForKind([...known, ''].join('\n'), 'person') as PersonRecord

    await saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smythe' })

    const onDisk = vault.readFile('person/person_alex.toml')
    expect(onDisk).toContain('lastName = "Smythe"')
    expect(onDisk).not.toMatch(/pronouns|extension|plugin/u)
    const entry = at(readInbox(vault), 0)
    expect(entry).toMatchObject({
      id: 'dropped-fields:person/person_alex.toml', entryKind: 'dropped-fields', device: droppedFieldsConflictDevice,
      objectPath: 'person/person_alex.toml', objectType: 'person', conflictCopyPath: droppedFieldsConflictCopyPath('person/person_alex.toml'),
    })
    const record = JSON.parse(vault.readFile(entry.conflictCopyPath as string)) as Record<string, string>
    expect(record.localValue).toBe(onDisk)
    // Restore (keep remote) writes the remote side: the save's values, and the dropped key and table back.
    expect(record.remoteValue).toContain('pronouns = "they"')
    expect(record.remoteValue).toContain('[extension]\norigin = "plugin"')
    expect(parseWorkspaceObjectForKind(at(record, 'remoteValue'), 'person')).toMatchObject({ lastName: 'Smythe' })
  })

  it('a save whose dropped fields cannot reach the inbox says so with their text: never dropped silently (SD5, STORE-4)', async () => {
    const vault = createTestVault({
      files: {
        'person/person_alex.toml': ['format = "poutine.person.v1"', 'id = "person_alex"', 'firstName = "Alex"', 'favorite = false', 'createdAt = 2026-05-09T00:00:00.000Z', 'updatedAt = 2026-05-09T00:00:00.000Z', 'pronouns = "they"', ''].join('\n'),
        '.poutine/sync/conflict-inbox.json': '{"not": "a list"}\n',
      },
    })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const error = await saveWorkspaceObject(vault.root, 'person', { ...inApp, firstName: 'Al' }).catch((caught: unknown) => caught) as VaultSaveConflictError
    expect(error).toBeInstanceOf(VaultSaveConflictError)
    expect(error.message).toMatch(/^person\/person_alex\.toml was saved without the fields Poutine doesn't use, and they could NOT be put in the sync conflict inbox/u)
    expect(error.unrecordedEdit).toBe('pronouns = "they"')
    expect(vault.readFile('.poutine/sync/conflict-inbox.json')).toBe('{"not": "a list"}\n')
  })

  it('a later save records the dropped fields again with fresh sides, until the entry is restored or discarded (SD5, D4)', async () => {
    const known = [
      'format = "poutine.person.v1"', 'id = "person_alex"', 'firstName = "Alex"', 'lastName = "Smith"', 'favorite = false',
      'createdAt = 2026-05-09T00:00:00.000Z', 'updatedAt = 2026-05-09T00:00:00.000Z',
    ]
    const vault = createTestVault({ files: { 'person/person_alex.toml': [...known, 'pronouns = "they" # asked', ''].join('\n') } })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const record = () => JSON.parse(vault.readFile(droppedFieldsConflictCopyPath('person/person_alex.toml'))) as Record<string, string>

    await saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smythe' })
    expect(vault.readFile('person/person_alex.toml')).not.toContain('pronouns')
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smythe', favorite: true })
    const onDisk = vault.readFile('person/person_alex.toml')
    expect(record().localValue).toBe(onDisk)
    expect(record().remoteValue).toContain('pronouns = "they" # asked')
    expect(parseWorkspaceObjectForKind(at(record(), 'remoteValue'), 'person')).toMatchObject({ lastName: 'Smythe', favorite: true })

    // Restore: the resolver writes the remote side and removes the entry; a later save drops the field again, freshly.
    vault.writeFile('person/person_alex.toml', at(record(), 'remoteValue'))
    vault.writeFile('.poutine/sync/conflict-inbox.json', '[]\n')
    const restored = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    await saveWorkspaceObject(vault.root, 'person', { ...restored, firstName: 'Al' })
    expect(readInbox(vault).map((entry) => entry.id)).toEqual(['dropped-fields:person/person_alex.toml'])
    expect(record().remoteValue).toContain('firstName = "Al"')

    // Discard: the entry is gone, and a later save that has nothing to drop does not bring it back.
    vault.writeFile('.poutine/sync/conflict-inbox.json', '[]\n')
    await saveWorkspaceObject(vault.root, 'person', { ...restored, firstName: 'Alex' })
    expect(readInbox(vault)).toEqual([])
  })

  it('keeps a CRLF file CRLF when the app rewrites it', async () => {
    const vault = createTestVault()
    const crlf = serializeWorkspaceObject('note', seededNote({ id: 'note_crlf0001', body: 'Title\n\n- [ ] one\n- [ ] two' }), { preserveUnknownFrom: null }).replace(/\n/gu, '\r\n')
    vault.writeFile('note/note_crlf0001.md', crlf)
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_crlf0001.md')

    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Title\n\n- [x] one\n- [ ] two' })
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Title\n\n- [x] one\n- [x] two' })

    const written = vault.readFile('note/note_crlf0001.md')
    expect(written).toContain('- [x] one\r\n- [x] two')
    expect(written.replace(/\r\n/gu, '')).not.toContain('\n')
  })

  it('a new file seeded from another (a clone, FR82) starts with its comments, not its known fields, and records nothing', async () => {
    const vault = createTestVault({
      files: {
        'person/person_alex.toml': [
          '# kept by hand',
          'format = "poutine.person.v1"',
          'id = "person_alex"',
          'firstName = "Alex"',
          'lastName = "Smith"',
          'favorite = false',
          'createdAt = 2026-05-09T00:00:00.000Z',
          'updatedAt = 2026-05-09T00:00:00.000Z',
          'emails = ["alex@example.com"]',
          '',
          '[plugin]',
          'owner = "contacts"',
          '',
        ].join('\n'),
      },
    })
    vault.installElectronApi()
    const clone = seededPerson({ id: 'person_clone', firstName: 'Alex (copy)' })
    await saveWorkspaceObject(vault.root, 'person', clone, { unknownFromPath: 'person/person_alex.toml' })
    const onDisk = vault.readFile('person/person_clone.toml')
    expect(onDisk).toContain('# kept by hand')
    // The seed still holds its unknown table: the clone writes the schema keys and records nothing (SD5).
    expect(onDisk).not.toContain('[plugin]')
    expect(existsSync(join(vault.root, '.poutine/sync/conflict-inbox.json'))).toBe(false)
    expect(onDisk).toContain('id = "person_clone"')
    expect(onDisk).not.toContain('person_alex')
  })

  it('does not read a clone seed when the file already exists', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const realRead = api.readFile.getMockImplementation()!
    api.readFile.mockImplementation(async (path: string) => {
      if (path.includes('person_seed')) throw new Error('EIO: seed should not be read')
      return realRead(path)
    })
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, firstName: 'Alexis' }, { unknownFromPath: 'person/person_seed.toml' })
    expect(vault.readFile('person/person_alex.toml')).toContain('firstName = "Alexis"')
  })

  it('saves new objects that have no file yet', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    await saveWorkspaceObject(vault.root, 'person', seededPerson({ id: 'person_new', firstName: 'New' }))
    expect(vault.readFile('person/person_new.toml')).toContain('firstName = "New"')
  })

  it('a save carries its agent run id to the vault write, and a user save carries none (FR87)', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    const api = (window as unknown as { poutine: Record<string, (...args: never[]) => Promise<unknown>> }).poutine
    const queued = vi.fn((path: string, content: string, condition: { expectedRevision?: string; createOnly?: boolean }) =>
      api.writeFileIfUnchanged?.(...([path, content, condition.createOnly ? null : condition.expectedRevision] as never[])))
    api.queueVaultTextWrite = queued as never
    await saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_runnote1', body: 'Run' }), { agentRunId: 'run-1' })
    await saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_usernote', body: 'User' }))
    expect(queued).toHaveBeenCalledTimes(2)
    expect(queued.mock.calls.map((call) => call.slice(3))).toEqual([[{ agentRunId: 'run-1' }], []])
  })

  it('refuses an edit that changes createdAt and leaves the file untouched', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const before = vault.readFile('person/person_alex.toml')
    await expect(saveObjectThroughBoundary(vault.root, 'person', { ...inApp, createdAt: '2020-01-01T00:00:00.000Z' })).rejects.toThrow(/must not change createdAt/)
    expect(vault.readFile('person/person_alex.toml')).toBe(before)
  })

  it('refuses a save whose recorded basis does not parse and whose file is gone', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    recordObjectBase(`${vault.root}/note/note_abcd1234.md`, 'this is not the note')
    await expect(saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_abcd1234', body: 'Plan: in app' }))).rejects.toThrow(/based on does not parse/)
  })
})

describe('vault save boundary: compare-before-write', () => {
  it('external edit then in-app save of another field keeps both edits', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')

    vault.writeFile('person/person_alex.toml', vault.readFile('person/person_alex.toml').replace('lastName = "Smith"', 'lastName = "Smythe"'))
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, favorite: true })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('person/person_alex.toml'), 'person') as PersonRecord
    expect(onDisk).toMatchObject({ lastName: 'Smythe', favorite: true })
  })

  it('a stale in-app note body never overwrites an external body edit', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Shopping' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')

    const external = serializeWorkspaceObject('note', { ...inApp, body: 'Shopping\n\n- [ ] milk\n- [ ] eggs' }, { preserveUnknownFrom: null })
    vault.writeFile('note/note_abcd1234.md', external)
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, sequence: 3 })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord
    expect(onDisk.body).toBe('Shopping\n\n- [ ] milk\n- [ ] eggs')
    expect(onDisk.sequence).toBe(3)
  })

  it('edits to different lines of a markdown body merge cleanly', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Title\n\nfirst\nsecond\nthird' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')

    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Title\n\nfirst\nsecond\nthird\n- [ ] external item' }, { preserveUnknownFrom: null }))
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Title edited\n\nfirst\nsecond\nthird' })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord
    expect(onDisk.body).toBe('Title edited\n\nfirst\nsecond\nthird\n- [ ] external item')
  })

  it('conflicting edits leave the file untouched and land in the conflict inbox', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')

    const external = serializeWorkspaceObject('note', { ...inApp, body: 'Plan: external rewrite' }, { preserveUnknownFrom: null })
    vault.writeFile('note/note_abcd1234.md', external)
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite' })).rejects.toThrow(/changed on disk/i)

    expect(vault.readFile('note/note_abcd1234.md')).toBe(external)
    const inbox = readInbox(vault)
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ objectPath: 'note/note_abcd1234.md', objectType: 'note', lifecycle: 'temporary' })
    const record = JSON.parse(vault.readFile(String(at(inbox, 0).conflictCopyPath))) as Record<string, unknown>
    expect(record).toMatchObject({ path: 'note/note_abcd1234.md', localValue: external })
    expect(String(record.remoteValue)).toContain('Plan: in-app rewrite')

    // Saving again (autosave retry) updates the same inbox entry instead of piling up.
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite v2' })).rejects.toThrow(/changed on disk/i)
    expect(readInbox(vault)).toHaveLength(1)
  })

  it('keystrokes that race an external edit (same line, or the line next to it) merge instead of going to the conflict inbox', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan\n\nBuy milk and eggs' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')

    // Another editor appends a checklist line and edits the same line's end…
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan\n\nBuy milk and eggs today\n- [ ] EXTERNAL' }, { preserveUnknownFrom: null }))
    // …while the debounced in-app save carries a word typed earlier in that line.
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan\n\nBuy oat milk and eggs' })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord
    expect(onDisk.body).toBe('Plan\n\nBuy oat milk and eggs today\n- [ ] EXTERNAL')
    expect(existsSync(join(vault.root, '.poutine/sync/conflict-inbox.json')) ? readInbox(vault) : []).toEqual([])
  })

  it('"Save Draft Over Latest Base" resolves the conflict with the in-app version and clears the inbox entry', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan: external rewrite', sequence: 9 }, { preserveUnknownFrom: null }))
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite' })).rejects.toThrow(/changed on disk/i)
    expect(readInbox(vault)).toHaveLength(1)

    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite' })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord
    expect(onDisk.body).toBe('Plan: in-app rewrite')
    expect(onDisk.sequence).toBe(9)
    expect(readInbox(vault)).toEqual([])
  })

  it('"Discard Changes" adopts the disk version so later edits build on it', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan: external rewrite' }, { preserveUnknownFrom: null }))
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite' })).rejects.toThrow(/changed on disk/i)

    const reloaded = await reloadObjectFromDisk(vault.root, 'note', 'note_abcd1234') as NoteRecord
    expect(reloaded.body).toBe('Plan: external rewrite')
    expect(readInbox(vault)).toEqual([])
    await saveWorkspaceObject(vault.root, 'note', { ...reloaded, body: 'Plan: external rewrite, then edited in app' })

    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: external rewrite, then edited in app')
  })

  it('a write that races an external change is rejected by the write precondition and merged', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const baseText = vault.readFile('person/person_alex.toml')

    // The external edit lands after the boundary read the file but before it wrote.
    vault.writeFile('person/person_alex.toml', baseText.replace('lastName = "Smith"', 'lastName = "Smythe"'))
    api.readFile.mockImplementationOnce(async () => baseText)
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, favorite: true })

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('person/person_alex.toml'), 'person') as PersonRecord
    expect(onDisk).toMatchObject({ lastName: 'Smythe', favorite: true })
  })

  it('consecutive in-app saves without external changes are plain writes', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'one' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'one two' })
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'three' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('three')
  })
})

describe('vault save boundary: create-if-absent', () => {
  it('create on an existing id fails and leaves the existing file untouched', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex_smith', firstName: 'Alex', lastName: 'Smith', favorite: true }) }] })
    vault.installElectronApi()
    const before = vault.readFile('person/person_alex_smith.toml')

    await expect(saveWorkspaceObject(vault.root, 'person', seededPerson({ id: 'person_alex_smith', firstName: 'alex', lastName: 'smith' }), { createOnly: true }))
      .rejects.toThrow(/already exists/i)
    expect(vault.readFile('person/person_alex_smith.toml')).toBe(before)
  })

  it('create of a new id writes the file', async () => {
    const vault = createTestVault()
    vault.installElectronApi()
    await saveWorkspaceObject(vault.root, 'person', seededPerson({ id: 'person_new', firstName: 'New' }), { createOnly: true })
    expect(vault.readFile('person/person_new.toml')).toContain('firstName = "New"')
  })
})

describe('vault save boundary: panel adopted an external change', () => {
  async function externalEditPickedUpByWatcher() {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Verification note\n\n* [ ] Buy oat milk' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Verification note\n\n- [ ] Buy oat milk\n- [ ] EXTERNAL LINE from another editor' }, { preserveUnknownFrom: null }))
    // Watcher → scoped reindex reads the changed file and hands it to the open panel.
    const reloaded = (await loadVaultFiles(vault.root, [`${vault.root}/note/note_abcd1234.md`])).objects as NoteRecord[]
    return { vault, reloaded }
  }

  it('a clean panel that adopted the external change saves its next edit normally (no conflict)', async () => {
    const { vault, reloaded } = await externalEditPickedUpByWatcher()
    adoptDiskBasesForCleanObjects(vault.root, reloaded, () => false)
    const edited = { ...at(reloaded, 0), body: 'Verification note\n\n* [ ] Buy oat milk\n* [ ] EXTERNAL LINE from another editor plus in-app words' }

    await saveWorkspaceObject(vault.root, 'note', edited)

    const onDisk = parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord
    expect(onDisk.body).toContain('EXTERNAL LINE from another editor plus in-app words')
    expect(vault.listFiles().some((file) => file.path.includes('conflict-inbox'))).toBe(false)
  })

  it('a dirty panel keeps its old base, so its stale draft is merged rather than written over the external change', async () => {
    const { vault, reloaded } = await externalEditPickedUpByWatcher()
    adoptDiskBasesForCleanObjects(vault.root, reloaded, () => true)
    await saveWorkspaceObject(vault.root, 'note', { ...at(reloaded, 0), body: 'Verification note\n\n* [ ] Buy oat milk', sequence: 2 })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toContain('EXTERNAL LINE')
  })
})

// Mutation-testing gaps (npm run test:mutation -- --only save-boundary): platform
// fallbacks, retry limits, unparseable disk text, what a conflict reports and what a
// successful or discarded save leaves behind.
describe('vault save boundary: platforms, retries and bookkeeping', () => {
  it('refuses to save without a write API, and writes as new when it cannot read the file', async () => {
    const note = seededNote({ id: 'note_abcd1234', body: 'hello' })
    await expect(saveObjectThroughBoundary('/vault', 'note', note)).rejects.toThrow('Vault API is unavailable.')
    const writeFile = vi.fn(async () => undefined)
    Object.defineProperty(window, 'poutine', { configurable: true, value: { writeFile } })
    await saveObjectThroughBoundary('/vault', 'note', note)
    expect(writeFile).toHaveBeenCalledExactlyOnceWith('/vault/note/note_abcd1234.md', expect.stringContaining('hello'))
  })

  it('on a platform without an atomic conditional write, re-checks the file right before writing and merges a change that landed', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    const api = vault.installElectronApi()
    Reflect.deleteProperty(window.poutine as object, 'writeFileIfUnchanged')
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const baseText = vault.readFile('person/person_alex.toml')
    vault.writeFile('person/person_alex.toml', baseText.replace('lastName = "Smith"', 'lastName = "Smythe"'))
    api.readFile.mockImplementationOnce(async () => baseText)

    await saveWorkspaceObject(vault.root, 'person', { ...inApp, favorite: true })

    expect(parseWorkspaceObjectForKind(vault.readFile('person/person_alex.toml'), 'person')).toMatchObject({ lastName: 'Smythe', favorite: true })
    expect(api.writeFile).toHaveBeenCalledTimes(1)
  })

  it('gives up after three writes the disk keeps changing under, leaving the file alone', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'one' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    const before = vault.readFile('note/note_abcd1234.md')
    api.writeFileIfUnchanged.mockImplementation(async () => ({ ok: false, reason: 'changed', currentRevision: 'someone else' }))

    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'two' })).rejects.toThrow(/kept changing on disk/)
    expect(api.writeFileIfUnchanged).toHaveBeenCalledTimes(3)
    expect(vault.readFile('note/note_abcd1234.md')).toBe(before)
  })

  it('fails a create that loses the race to another create of the same id at once', async () => {
    const vault = createTestVault()
    const api = vault.installElectronApi()
    api.writeFileIfUnchanged.mockImplementation(async () => ({ ok: false, reason: 'exists', currentRevision: 'theirs' }))
    await expect(saveWorkspaceObject(vault.root, 'person', seededPerson({ id: 'person_new', firstName: 'New' }), { createOnly: true }))
      .rejects.toThrow(/already exists/)
    expect(api.writeFileIfUnchanged).toHaveBeenCalledTimes(1)
  })

  it('keeps LF files LF, and writes every line of a CRLF file with CRLF', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'one\ntwo' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'one\ntwo\nthree' })
    expect(vault.readFile('note/note_abcd1234.md')).not.toContain('\r')

    vault.writeFile('note/note_abcd1234.md', vault.readFile('note/note_abcd1234.md').replace(/\n/gu, '\r\n'))
    clearObjectBases()
    const crlf = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    await saveWorkspaceObject(vault.root, 'note', { ...crlf, body: 'one\ntwo\nthree\nfour' })
    const lines = vault.readFile('note/note_abcd1234.md').split('\n').slice(0, -1)
    expect(lines.length).toBeGreaterThan(4)
    expect(lines.every((line) => line.endsWith('\r'))).toBe(true)
  })

  it('overwrites an existing file the app has no base for (nothing to merge against)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: on disk' }) }] })
    vault.installElectronApi()
    await saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_abcd1234', body: 'Plan: in app' }))
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: in app')
  })

  it('never overwrites a file in another format when no base is recorded: the in-app copy goes to the conflict inbox (lens-data 9)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: on disk' }) }] })
    vault.installElectronApi()
    const foreign = '+++\nformat = "poutine.note.v2"\nid = "note_abcd1234"\nfutureField = 1\n+++\nBody\n'
    vault.writeFile('note/note_abcd1234.md', foreign)
    await expect(saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_abcd1234', body: 'Plan: in app' }))).rejects.toThrow(/format this version does not read/)
    expect(vault.readFile('note/note_abcd1234.md')).toBe(foreign)
    const record = JSON.parse(vault.readFile(String(at(readInbox(vault), 0).conflictCopyPath))) as Record<string, unknown>
    expect(record).toMatchObject({ path: 'note/note_abcd1234.md', localValue: foreign })
  })

  it('never overwrites a file it cannot parse, with or without a base: the in-app copy goes to the conflict inbox (VF5)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: on disk' }) }] })
    vault.installElectronApi()
    const [first, ...rest] = vault.readFile('note/note_abcd1234.md').split('\n')
    const unreadable = [first, 'title = [unclosed', ...rest].join('\n')
    vault.writeFile('note/note_abcd1234.md', unreadable)

    await expect(saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_abcd1234', body: 'Plan: in app' }))).rejects.toThrow(/does not parse on disk.*not overwritten/i)
    expect(vault.readFile('note/note_abcd1234.md')).toBe(unreadable)
    const record = JSON.parse(vault.readFile(String(at(readInbox(vault), 0).conflictCopyPath))) as Record<string, unknown>
    expect(record).toMatchObject({ path: 'note/note_abcd1234.md', localValue: unreadable })
    expect(String(record.remoteValue)).toContain('Plan: in app')

    // "Save Draft Over Latest Base" is the user's choice to replace the file with the in-app version.
    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    await saveWorkspaceObject(vault.root, 'note', seededNote({ id: 'note_abcd1234', body: 'Plan: in app' }))
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: in app')
  })

  it('merges an external edit, and the unknown field it added goes to the inbox (SD5, D4)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    vault.writeFile('person/person_alex.toml', `${vault.readFile('person/person_alex.toml').replace('lastName = "Smith"', 'lastName = "Smythe"')}customField = "kept"\n`)
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, favorite: true })
    const onDisk = vault.readFile('person/person_alex.toml')
    expect(onDisk).not.toContain('customField')
    expect(parseWorkspaceObjectForKind(onDisk, 'person')).toMatchObject({ lastName: 'Smythe', favorite: true })
    const record = JSON.parse(vault.readFile(droppedFieldsConflictCopyPath('person/person_alex.toml'))) as Record<string, string>
    expect(record.localValue).toBe(onDisk)
    expect(record.remoteValue).toContain('customField = "kept"')
    expect(parseWorkspaceObjectForKind(at(record, 'remoteValue'), 'person')).toMatchObject({ lastName: 'Smythe', favorite: true })
  })

  it('reports a conflict with its fields, path and id, and announces it to the app', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan: external rewrite' }, { preserveUnknownFrom: null }))
    const events: unknown[] = []
    const listener = (event: Event) => events.push((event as CustomEvent).detail)
    window.addEventListener(vaultSaveConflictEvent, listener)
    try {
      const error = await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in-app rewrite' }).catch((caught: unknown) => caught) as VaultSaveConflictError
      expect(error).toBeInstanceOf(VaultSaveConflictError)
      expect(error.message).toBe('note/note_abcd1234.md changed on disk while it was being edited (body). The file was not overwritten; the in-app version is in the sync conflict inbox.')
      expect(error).toMatchObject({ kind: 'note', objectId: 'note_abcd1234', path: 'note/note_abcd1234.md' })
    } finally {
      window.removeEventListener(vaultSaveConflictEvent, listener)
    }
    expect(events).toEqual([{ root: vault.root, kind: 'note', objectId: 'note_abcd1234', relativePath: 'note/note_abcd1234.md' }])
  })

  it('treats an unparseable disk file as a conflict (no field list) unless the in-app version is preferred', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', '+++\nthis is not = = toml\n')
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' }))
      .rejects.toThrow('note/note_abcd1234.md changed on disk while it was being edited. The file was not overwritten')
    expect(vault.readFile('note/note_abcd1234.md')).toBe('+++\nthis is not = = toml\n')

    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: in app')
  })

  it('moves the base to each in-app write, so consecutive edits of the same words never conflict with themselves', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: first' })
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: second' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: second')
  })

  it('prefers the in-app version for one save only, and a reload cancels a pending preference', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    const externalEdit = (body: string) => vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body }, { preserveUnknownFrom: null }))

    externalEdit('Plan: outsideone')
    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: insideone' })
    externalEdit('Plan: outsidetwo')
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: insidetwo' })).rejects.toThrow(/changed on disk/)

    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    const reloaded = await reloadObjectFromDisk(vault.root, 'note', 'note_abcd1234') as NoteRecord
    externalEdit('Plan: outsidethree')
    await expect(saveWorkspaceObject(vault.root, 'note', { ...reloaded, body: 'Plan: insidethree' })).rejects.toThrow(/changed on disk/)
  })

  it('forgets the base of a file that is gone on reload, so a recreated file is not merged against it', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.deleteFile('note/note_abcd1234.md')
    expect(await reloadObjectFromDisk(vault.root, 'note', 'note_abcd1234')).toBeNull()
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan: recreated elsewhere' }, { preserveUnknownFrom: null }))
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: in app')
  })

  it('never claims the edit is in the conflict inbox when recording it there failed (STORE-4)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    vault.writeFile('person/person_alex.toml', serializeWorkspaceObject('person', { ...inApp, lastName: 'Smythe' }, { preserveUnknownFrom: null }))
    const realWrite = api.writeFile.getMockImplementation()!
    api.writeFile.mockImplementation(async (path: string, content: string) => {
      if (path.includes('conflict')) throw new Error('ENOSPC: no space left on device')
      return realWrite(path, content)
    })
    const realConditional = api.writeFileIfUnchanged.getMockImplementation()!
    api.writeFileIfUnchanged.mockImplementation(async (path, content, expected) => {
      if (path.includes('conflict')) throw new Error('ENOSPC: no space left on device')
      return realConditional(path, content, expected)
    })

    const save = saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smithers' })

    await expect(save).rejects.toThrow(/could NOT be saved to the sync conflict inbox \(ENOSPC/)
    await expect(save).rejects.not.toThrow(/the in-app version is in the sync conflict inbox/)
    const error = (await save.then(() => null, (caught: unknown) => caught)) as VaultSaveConflictError
    expect(error.inboxRecorded).toBe(false)
    // W6a: the notice holds the only copy of the edit, so a closed panel loses nothing.
    expect(error.unrecordedEdit).toContain('Smithers')
    expect(vaultSaveErrorText(error, 'Unable to save person.')).toMatch(/Copy your edit from this notice[\s\S]*Your in-app version[\s\S]*Smithers/)
    expect(vaultSaveErrorText(new VaultSaveConflictError({ kind: 'person', objectId: 'p', path: 'p.toml' }, 'Changed.'), '')).toBe('Changed.')
  })

  it('stamps a conflict-inbox entry with a millisecond UTC timestamp (STORE-10)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    vault.writeFile('person/person_alex.toml', serializeWorkspaceObject('person', { ...inApp, lastName: 'Smythe' }, { preserveUnknownFrom: null }))
    await expect(saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smithers' })).rejects.toThrow()
    expect(at(readInbox(vault), 0).detectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u)
  })

  it('never writes over a file that exists but cannot be read (READ-2)', async () => {
    const files = new Map([['/vault/person/person_alex.toml', 'format = "poutine.person.v1"\nid = "person_alex"\n']])
    const writeFile = vi.fn(async (path: string, content: string) => { files.set(path, content); return { ok: true as const } })
    Object.defineProperty(window, 'poutine', {
      configurable: true,
      value: { readFile: vi.fn(async () => { throw new Error('EACCES: permission denied') }), writeFile },
    })
    await expect(saveObjectThroughBoundary('/vault', 'person', seededPerson({ id: 'person_alex', firstName: 'Alex' }))).rejects.toThrow(/could not be read/)
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('saves on a platform that only has the conditional write', async () => {
    const vault = createTestVault()
    const api = vault.installElectronApi()
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile: api.readFile, writeFileIfUnchanged: api.writeFileIfUnchanged } })
    await saveObjectThroughBoundary(vault.root, 'person', seededPerson({ id: 'person_new', firstName: 'New' }))
    expect(vault.readFile('person/person_new.toml')).toContain('firstName = "New"')
  })

  it('recreates an object deleted on disk under an in-app edit', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.deleteFile('note/note_abcd1234.md')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: kept' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: kept')
  })

  it('lists every clashing field in a conflict', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    vault.writeFile('person/person_alex.toml', serializeWorkspaceObject('person', { ...inApp, firstName: 'Alexis', lastName: 'Smythe' }, { preserveUnknownFrom: null }))
    await expect(saveWorkspaceObject(vault.root, 'person', { ...inApp, firstName: 'Alexandra', lastName: 'Smithers' })).rejects.toThrow('(firstName, lastName)')
  })

  it('retries a plain save whose new file was created meanwhile, merging instead of failing', async () => {
    const vault = createTestVault()
    const api = vault.installElectronApi()
    const real = api.writeFileIfUnchanged.getMockImplementation()!
    api.writeFileIfUnchanged.mockImplementationOnce(async (path, content, expected) => {
      vault.writeFile('person/person_new.toml', serializeWorkspaceObject('person', seededPerson({ id: 'person_new', firstName: 'New', lastName: 'Elsewhere' }), { preserveUnknownFrom: null }))
      return real(path, content, expected)
    })
    await saveObjectThroughBoundary(vault.root, 'person', seededPerson({ id: 'person_new', firstName: 'New' }))
    expect(api.writeFileIfUnchanged).toHaveBeenCalledTimes(2)
    expect(vault.readFile('person/person_new.toml')).toContain('firstName = "New"')
  })

  it('does not adopt an unparseable file as the base on reload, so the next save still refuses to overwrite it', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    vault.writeFile('note/note_abcd1234.md', '+++\nthis is not = = toml\n')
    expect(await reloadObjectFromDisk(vault.root, 'note', 'note_abcd1234')).toBeNull()
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' })).rejects.toThrow(/changed on disk/)
    expect(vault.readFile('note/note_abcd1234.md')).toBe('+++\nthis is not = = toml\n')
  })

  it('a base that does not parse conflicts unless the in-app version is preferred', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan: draft' }) }] })
    vault.installElectronApi()
    const inApp = await openInApp<NoteRecord>(vault.root, 'note/note_abcd1234.md')
    const path = `${vault.root}/note/note_abcd1234.md`
    const external = serializeWorkspaceObject('note', { ...inApp, body: 'Plan: external' }, { preserveUnknownFrom: null })
    recordObjectBase(path, 'this is not the note')
    vault.writeFile('note/note_abcd1234.md', external)
    await expect(saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' }))
      .rejects.toThrow('note/note_abcd1234.md changed on disk while it was being edited. The file was not overwritten')
    expect(vault.readFile('note/note_abcd1234.md')).toBe(external)

    recordObjectBase(path, 'this is not the note')
    preferInAppVersionOnNextSave(vault.root, 'note', 'note_abcd1234')
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Plan: in app' })
    expect((parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body).toBe('Plan: in app')
  })

  it('a conflict on a platform that cannot write the inbox says the edit was not recorded (STORE-4)', async () => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const external = serializeWorkspaceObject('person', { ...inApp, lastName: 'Smythe' }, { preserveUnknownFrom: null })
    vault.writeFile('person/person_alex.toml', external)
    Object.defineProperty(window, 'poutine', { configurable: true, value: { readFile: api.readFile, writeFileIfUnchanged: api.writeFileIfUnchanged } })
    const save = saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smithers' })
    await expect(save).rejects.toThrow(/could NOT be saved to the sync conflict inbox \(this device cannot write the inbox\)/)
    await expect(save).rejects.not.toThrow(/the in-app version is in the sync conflict inbox/)
    const error = await save.then(() => null, (caught: unknown) => caught) as VaultSaveConflictError
    expect(error.inboxRecorded).toBe(false)
    expect(vault.readFile('person/person_alex.toml')).toBe(external)
  })

  it.each([
    ['a non-Error', { message: 'disk full' }],
    ['an Error with no message', new Error('')],
  ])('a conflict whose inbox write throws %s says the edit was not recorded (STORE-4)', async (_label, thrown) => {
    const vault = createTestVault({ objects: [{ kind: 'person', object: seededPerson({ id: 'person_alex', firstName: 'Alex', lastName: 'Smith' }) }] })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const external = serializeWorkspaceObject('person', { ...inApp, lastName: 'Smythe' }, { preserveUnknownFrom: null })
    vault.writeFile('person/person_alex.toml', external)
    const realWrite = api.writeFile.getMockImplementation()!
    api.writeFile.mockImplementation(async (path: string, content: string) => {
      if (path.includes('conflict')) return rejectWith(thrown)
      return realWrite(path, content)
    })
    const realConditional = api.writeFileIfUnchanged.getMockImplementation()!
    api.writeFileIfUnchanged.mockImplementation(async (path, content, expected) => {
      if (path.includes('conflict')) return rejectWith(thrown)
      return realConditional(path, content, expected)
    })
    const save = saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smithers' })
    await expect(save).rejects.toThrow(/could NOT be saved to the sync conflict inbox \(unknown error\)/)
    await expect(save).rejects.not.toThrow(/disk full/)
    expect(vault.readFile('person/person_alex.toml')).toBe(external)
  })

  it.each([
    ['a non-Error', { message: 'disk full' }],
    ['an Error with no message', new Error('')],
  ])('dropped fields whose inbox write throws %s are named as an unknown error (SD5, STORE-4)', async (_label, thrown) => {
    const vault = createTestVault({
      files: {
        'person/person_alex.toml': ['format = "poutine.person.v1"', 'id = "person_alex"', 'firstName = "Alex"', 'favorite = false', 'createdAt = 2026-05-09T00:00:00.000Z', 'updatedAt = 2026-05-09T00:00:00.000Z', 'pronouns = "they"', ''].join('\n'),
      },
    })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    const realWrite = api.writeFile.getMockImplementation()!
    api.writeFile.mockImplementation(async (path: string, content: string) => {
      if (path.includes('conflict')) return rejectWith(thrown)
      return realWrite(path, content)
    })
    const error = await saveWorkspaceObject(vault.root, 'person', { ...inApp, firstName: 'Al' }).catch((caught: unknown) => caught) as VaultSaveConflictError
    expect(error).toBeInstanceOf(VaultSaveConflictError)
    expect(error.message).toMatch(/was saved without the fields Poutine doesn't use, and they could NOT be put in the sync conflict inbox \(unknown error\)/)
    expect(error.message).not.toMatch(/disk full/)
    expect(error.unrecordedEdit).toBe('pronouns = "they"')
    expect(vault.readFile('person/person_alex.toml')).toContain('firstName = "Al"')
  })

  it('re-records dropped fields when reading the inbox fails, instead of dropping the save (SD5)', async () => {
    const known = [
      'format = "poutine.person.v1"', 'id = "person_alex"', 'firstName = "Alex"', 'lastName = "Smith"', 'favorite = false',
      'createdAt = 2026-05-09T00:00:00.000Z', 'updatedAt = 2026-05-09T00:00:00.000Z',
    ]
    const vault = createTestVault({ files: { 'person/person_alex.toml': [...known, 'pronouns = "they"', ''].join('\n') } })
    const api = vault.installElectronApi()
    const inApp = await openInApp<PersonRecord>(vault.root, 'person/person_alex.toml')
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smythe' })
    const realRead = api.readFile.getMockImplementation()!
    let inboxReads = 0
    api.readFile.mockImplementation(async (path: string) => {
      if (path.includes('conflict-inbox')) {
        inboxReads += 1
        if (inboxReads === 1) throw new Error('EIO: inbox unreadable')
      }
      return realRead(path)
    })
    await saveWorkspaceObject(vault.root, 'person', { ...inApp, lastName: 'Smythe', favorite: true })
    expect(inboxReads).toBeGreaterThan(1)
    const record = JSON.parse(vault.readFile(droppedFieldsConflictCopyPath('person/person_alex.toml'))) as Record<string, string>
    expect(record.remoteValue).toContain('favorite = true')
    expect(record.remoteValue).toContain('pronouns = "they"')
  })
})

describe('vault save boundary: a patch over disk (fromDisk)', () => {
  const card = (overrides: Partial<CardRecord> = {}): CardRecord => ({ ...createBlankCardRecord({ id: 'card_patch001', front: 'Q?', back: 'A' }, new Date('2026-07-01T09:00:00.000Z')), ...overrides })
  const bump = (disk: WorkspaceObject | null) => ({ ...(disk as CardRecord), repetitions: ((disk as CardRecord).repetitions ?? 0) + 1 })

  it('derives the write from the file as it is when the write runs, starting over when it changes', async () => {
    const vault = createTestVault({ objects: [{ kind: 'card', object: card({ repetitions: 1 }) }] })
    const api = vault.installElectronApi()
    const realWrite = api.writeFileIfUnchanged.getMockImplementation()!
    let raced = false
    api.writeFileIfUnchanged.mockImplementation(async (path, content, expected) => {
      if (!raced) {
        raced = true
        // Another window's write lands between this save's read and its write.
        vault.writeObject('card', card({ repetitions: 5, back: 'A, edited elsewhere' }))
      }
      return realWrite(path, content, expected)
    })
    await saveObjectThroughBoundary(vault.root, 'card', card(), { fromDisk: bump })
    const saved = parseWorkspaceObjectForKind(vault.readObjectFile('card', 'card_patch001'), 'card') as CardRecord
    expect(saved).toMatchObject({ repetitions: 6, back: 'A, edited elsewhere' })
  })

  it('writes nothing when the patch returns the disk object or null, and never writes over a file it cannot parse', async () => {
    const vault = createTestVault({ objects: [{ kind: 'card', object: card() }] })
    const api = vault.installElectronApi()
    const onDisk = vault.readFile('card/card_patch001.toml')
    const same = await saveObjectThroughBoundary(vault.root, 'card', card(), { fromDisk: (disk) => disk })
    const absent = await saveObjectThroughBoundary(vault.root, 'card', card({ id: 'card_absent01' }), { fromDisk: () => null })
    expect(same).toEqual({ path: `${vault.root}/card/card_patch001.toml`, content: onDisk })
    expect(absent).toEqual({ path: `${vault.root}/card/card_absent01.toml`, content: '' })
    expect(api.writeFile).not.toHaveBeenCalled()
    vault.writeCorruptFile('card/card_patch001.toml', 'format = "poutine.card.v1"\nid = [broken')
    await expect(saveObjectThroughBoundary(vault.root, 'card', card(), { fromDisk: bump })).rejects.toThrow()
    expect(vault.readFile('card/card_patch001.toml')).toContain('id = [broken')
  })

  it('refuses a patch that would write a different object id, and leaves the file as it was', async () => {
    const vault = createTestVault({ objects: [{ kind: 'card', object: card() }] })
    vault.installElectronApi()
    const before = vault.readFile('card/card_patch001.toml')
    await expect(saveObjectThroughBoundary(vault.root, 'card', card(), {
      fromDisk: (disk) => ({ ...(disk as CardRecord), id: 'card_patch002' }),
    })).rejects.toThrow('Cannot save card/card_patch001.toml: the patched object has another id (card_patch002).')
    expect(vault.readFile('card/card_patch001.toml')).toBe(before)
    expect(vault.listFiles().some((file) => file.path.includes('card_patch002'))).toBe(false)
  })
})
