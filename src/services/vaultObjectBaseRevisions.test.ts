import { afterEach, describe, expect, it } from 'vitest'
import {
  adoptDiskBasesForCleanObjects,
  clearObjectBases,
  forgetObjectBase,
  forgetObjectBasesUnder,
  objectBaseFor,
  objectBaseKey,
  recordObjectBase,
  recordObjectBaseIfAbsent,
  recordObservedDiskText,
} from './vaultObjectBaseRevisions'

// The save base registry the vault save boundary compares against (compare-before-write).
// Written for mutation testing (npm run test:mutation -- --only save-boundary): the
// boundary's own tests only reached these rules through whole saves.
afterEach(() => clearObjectBases())

describe('save base keys', () => {
  it('treats doubled slashes and iOS /private paths as the same file, and nothing else', () => {
    expect(objectBaseKey('/vault//task///task_1.toml')).toBe('/vault/task/task_1.toml')
    expect(objectBaseKey('/private/var/vault/task/task_1.toml')).toBe('/var/vault/task/task_1.toml')
    expect(objectBaseKey('/privatevault/task/task_1.toml')).toBe('/privatevault/task/task_1.toml')
    expect(objectBaseKey('/var/private/task/task_1.toml')).toBe('/var/private/task/task_1.toml')
    expect(objectBaseKey('C:\\vault\\task\\task_1.toml')).toBe('C:/vault/task/task_1.toml')
    expect(objectBaseKey('c:/vault\\task\\task_1.toml')).toBe(objectBaseKey('C:\\vault\\task\\task_1.toml'))
    recordObjectBase('/private/var/vault//task/task_1.toml', 'base text')
    expect(objectBaseFor('/var/vault/task/task_1.toml')).toBe('base text')
  })

  it('records a load base only once, and forgets or clears on request', () => {
    recordObjectBaseIfAbsent('/vault/task/task_1.toml', 'first read')
    recordObjectBaseIfAbsent('/vault/task/task_1.toml', 'later read')
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('first read')
    recordObjectBase('/vault/task/task_1.toml', 'own write')
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('own write')
    forgetObjectBase('/vault//task/task_1.toml')
    expect(objectBaseFor('/vault/task/task_1.toml')).toBeUndefined()
    recordObjectBase('/vault/task/task_2.toml', 'two')
    clearObjectBases()
    expect(objectBaseFor('/vault/task/task_2.toml')).toBeUndefined()
  })
})

describe('adoptDiskBasesForCleanObjects', () => {
  it('moves a clean object\'s base to the latest text read from disk, for .toml and .md files', () => {
    recordObjectBase('/vault/task/task_1.toml', 'old task')
    recordObservedDiskText('/vault/task/task_1.toml', 'external task v1')
    recordObservedDiskText('/vault/task/task_1.toml', 'external task v2')
    recordObservedDiskText('/vault/note/note_1.md', 'external note')
    adoptDiskBasesForCleanObjects('/vault', [{ id: 'task_1' }, { id: 'note_1' }], () => false)
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('external task v2')
    expect(objectBaseFor('/vault/note/note_1.md')).toBe('external note')
  })

  it('keeps a dirty object\'s base, and leaves objects nothing was read for alone', () => {
    recordObjectBase('/vault/task/task_1.toml', 'old task')
    recordObjectBase('/vault/task/task_2.toml', 'old two')
    recordObservedDiskText('/vault/task/task_1.toml', 'external task')
    adoptDiskBasesForCleanObjects('/vault', [{ id: 'task_1' }, { id: 'task_2' }], (object) => object.id === 'task_1')
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('old task')
    expect(objectBaseFor('/vault/task/task_2.toml')).toBe('old two')
  })

  it('adopts only files under the vault it is asked about', () => {
    recordObservedDiskText('/vault-two/task/task_1.toml', 'other vault')
    recordObservedDiskText('/elsewhere/vault/task/task_1.toml', 'nested elsewhere')
    adoptDiskBasesForCleanObjects('/vault/', [{ id: 'task_1' }], () => false)
    expect(objectBaseFor('/vault-two/task/task_1.toml')).toBeUndefined()
    expect(objectBaseFor('/elsewhere/vault/task/task_1.toml')).toBeUndefined()
    recordObservedDiskText('/private/vault/task/task_1.toml', 'this vault')
    adoptDiskBasesForCleanObjects('/vault/', [{ id: 'task_1' }], () => false)
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('this vault')
  })

  it('forgets the bases and disk reads of one unmounted vault only', () => {
    recordObjectBase('/vault/task/task_1.toml', 'own write')
    recordObjectBase('/vault-two/task/task_1.toml', 'other vault')
    recordObservedDiskText('/private/vault/task/task_2.toml', 'external task')
    recordObservedDiskText('/vault-two/task/task_2.toml', 'other external')
    forgetObjectBasesUnder('/vault/')
    expect(objectBaseFor('/vault/task/task_1.toml')).toBeUndefined()
    expect(objectBaseFor('/vault-two/task/task_1.toml')).toBe('other vault')
    adoptDiskBasesForCleanObjects('/vault', [{ id: 'task_2' }], () => false)
    adoptDiskBasesForCleanObjects('/vault-two', [{ id: 'task_2' }], () => false)
    expect(objectBaseFor('/vault/task/task_2.toml')).toBeUndefined()
    expect(objectBaseFor('/vault-two/task/task_2.toml')).toBe('other external')
  })

  it('forgets what was read from disk when the bases are cleared', () => {
    recordObservedDiskText('/vault/task/task_1.toml', 'external task')
    clearObjectBases()
    adoptDiskBasesForCleanObjects('/vault', [{ id: 'task_1' }], () => false)
    expect(objectBaseFor('/vault/task/task_1.toml')).toBeUndefined()
  })

  it('does not treat a copy or a non-object file as that object\'s disk text', () => {
    recordObjectBase('/vault/task/task_1.toml', 'own')
    recordObservedDiskText('/vault/task/task_1 2.toml', 'icloud copy')
    recordObservedDiskText('/vault/readme.txt', 'notes')
    adoptDiskBasesForCleanObjects('/vault', [{ id: 'task_1' }], () => false)
    expect(objectBaseFor('/vault/task/task_1.toml')).toBe('own')
    expect(objectBaseFor('/vault/task/task_1 2.toml')).toBeUndefined()
    expect(objectBaseFor('/vault/readme.txt')).toBeUndefined()
  })
})
