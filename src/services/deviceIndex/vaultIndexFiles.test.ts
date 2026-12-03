import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { makeVault, writeVaultObject } from '../../../electron/testFixtures/indexServiceFixtures'
import { taskRecordFixture } from '../../test/recordFixtures'
import { serializeWorkspaceObject } from '../../domain/objectYaml'
import { normalObjectStorageConfigs, objectRelativePath } from '../../domain/objectStorage'
import { parseWorkspaceObject } from '../../domain/objectYaml'
import { workspaceIndexSchemaVersion } from '../sqliteIndex'
import { IndexWriter } from './indexWriter'
import { nodeDeviceIndexPlatform, nodeVaultFileSource } from './nodePlatform'
import { indexFileName } from './protocol'
import type { SqlConnection } from '../readModel/sqlConnection'
import type { VaultFileSource } from './platform'
import { loadVaultIndexData, loadVaultIndexPaths } from './vaultIndexFiles'
import { useTempDirs } from '../../test/tempDirs'
import { yamlNoteRefusal } from '../../domain/tomlReader'
import { slashPath } from '../../domain/vaultPathIdentity'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// SEC-1: the indexer reads only files inside the vault: a reported path with `..` segments is
// never read, and a file whose real path (symlinks resolved) leaves the vault root is refused.

const folders: string[] = []
const writers: IndexWriter[] = []
afterEach(() => {
  // Windows cannot remove a directory while SQLite still has the index file open.
  for (const writer of writers.splice(0)) writer.close()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function setup() {
  const base = temp.make('poutine-index-files-')
  folders.push(base)
  const root = makeVault(join(base, 'vault'), 'vault_contained')
  const outside = join(base, 'outside')
  mkdirSync(outside)
  // A task file outside the vault, as a link target or a `..` path would reach it.
  const secret = taskRecordFixture({ id: 'task_secret', name: 'Outside the vault' })
  writeFileSync(join(outside, 'task_secret.toml'), serializeWorkspaceObject('task', secret, { preserveUnknownFrom: null }))
  mkdirSync(join(root, 'task'), { recursive: true })
  return { base, root, outside }
}

describe('vault index files stay inside the vault (SEC-1)', () => {
  it('never reads a reported path with .. segments', () => {
    const { root } = setup()
    writeVaultObject(root, taskRecordFixture({ id: 'task_inside', name: 'Inside' }))
    const loaded = loadVaultIndexPaths(nodeVaultFileSource, root, [
      { path: 'task/../../outside/task_secret.toml', status: 'M' },
      { path: '../outside/task_secret.toml', status: 'A' },
      { path: 'task/task_inside.toml', status: 'M' },
    ])
    expect(loaded.objects.map((object) => object.id)).toEqual(['task_inside'])
    expect(loaded.deletedPaths).toEqual([])
  })

  it('refuses a file whose symlink leaves the vault, and indexes one that stays inside', () => {
    const { root, outside } = setup()
    symlinkSync(join(outside, 'task_secret.toml'), join(root, 'task', 'task_secret.toml'))
    mkdirSync(join(root, 'linked'))
    writeFileSync(join(root, 'linked', 'task_inside.toml'), serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_inside', name: 'Inside' }), { preserveUnknownFrom: null }))
    symlinkSync(join(root, 'linked', 'task_inside.toml'), join(root, 'task', 'task_inside.toml'))
    const loaded = loadVaultIndexPaths(nodeVaultFileSource, root, [
      { path: 'task/task_secret.toml', status: 'M' },
      { path: 'task/task_inside.toml', status: 'M' },
    ])
    expect(loaded.objects.map((object) => object.id)).toEqual(['task_inside'])
    expect(loaded.errors.map((error) => error.path)).toEqual(['task/task_secret.toml'])
  })

  it('refuses a file reached through a symlinked folder that leaves the vault', () => {
    const { root, outside } = setup()
    rmSync(join(root, 'task'), { recursive: true })
    symlinkSync(outside, join(root, 'task'))
    const loaded = loadVaultIndexPaths(nodeVaultFileSource, root, [{ path: 'task/task_secret.toml', status: 'M' }])
    expect(loaded.objects).toEqual([])
    expect(loaded.errors).toHaveLength(1)
    // A full rebuild lists no file behind the link either.
    expect(loadVaultIndexData(nodeVaultFileSource, root).objects.map((object) => object.id)).not.toContain('task_secret')
  })
})

// SD2 (x14-conflict-copy, inverted): a cloud or Finder copy of an object's file is never
// indexed as the object, and removing it leaves the row holding the object's own file.
describe('copies of object files are never indexed as the original (SD2)', () => {
  const vaultId = 'vault_copies'

  function indexedVault() {
    const { base, root } = setup()
    writeVaultObject(root, taskRecordFixture({ id: 'task_a', name: 'Mine (this device)' }))
    const writer = IndexWriter.open(nodeDeviceIndexPlatform, join(base, indexFileName(workspaceIndexSchemaVersion)))
    writers.push(writer)
    writer.openVault(vaultId, root)
    writer.rebuild({ vaultId, root, head: null })
    return { root, writer }
  }

  function query<T>(writer: IndexWriter, read: (conn: SqlConnection) => T): T {
    const conn = nodeDeviceIndexPlatform.openConnection(writer.path, { readOnly: true })
    try {
      return read(conn)
    } finally {
      conn.close()
    }
  }

  /** Every object row of the vault, in every kind's table. */
  function rows(writer: IndexWriter) {
    return query(writer, (conn) => {
      const tables = new Set(conn.all("SELECT name FROM sqlite_master WHERE type = 'table'", []).map((row) => String(row.name)))
      return Object.values(normalObjectStorageConfigs).filter((config) => tables.has(config.kind)).flatMap((config) => conn
        .all(`SELECT id, path FROM ${config.kind} WHERE vault_id = ? ORDER BY id`, [vaultId])
        .map((row) => ({ kind: config.kind, id: String(row.id), path: String(row.path) })))
    })
  }

  function taskRows(writer: IndexWriter) {
    return query(writer, (conn) => conn.all('SELECT id, path, name FROM task WHERE vault_id = ? ORDER BY id', [vaultId]))
  }

  /** The gate: every indexed row's path is `vaultPathForObject(kind, id)` and the file there has that id. */
  function expectRowsMatchTheirFiles(writer: IndexWriter, root: string) {
    for (const row of rows(writer)) {
      expect(row.path).toBe(objectRelativePath(row.kind, row.id))
      expect(parseWorkspaceObject(readFileSync(join(root, row.path), 'utf8')).id).toBe(row.id)
    }
  }

  function writeCopy(root: string, name: string, title: string) {
    writeFileSync(join(root, 'task', name), serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_a', name: title }), { preserveUnknownFrom: null }))
    return `task/${name}`
  }

  it.each(['task_a 2.toml', 'task_a copy.toml', 'task_a (Sample conflicted copy 2026-10-01).toml'])('keeps the row on the original for %s, before and after the copy is removed', (name) => {
    const { root, writer } = indexedVault()
    const copy = writeCopy(root, name, 'Theirs (other device)')
    writer.apply({ vaultId, root, changes: [{ path: copy, status: 'A' }], source: 'sync' })
    expect(taskRows(writer)).toEqual([{ id: 'task_a', path: 'task/task_a.toml', name: 'Mine (this device)' }])
    expectRowsMatchTheirFiles(writer, root)

    rmSync(join(root, copy))
    writer.apply({ vaultId, root, changes: [{ path: copy, status: 'D' }], source: 'sync' })
    expect(taskRows(writer).map((row) => row.name)).toEqual(['Mine (this device)'])
  })

  it('re-reads the original when a copy is removed, so a stale row is fixed without a rebuild', () => {
    const { root, writer } = indexedVault()
    const copy = writeCopy(root, 'task_a 2.toml', 'Theirs (other device)')
    // The original changed on disk while only the copy's removal is reported.
    writeVaultObject(root, taskRecordFixture({ id: 'task_a', name: 'Mine, edited' }))
    rmSync(join(root, copy))
    writer.apply({ vaultId, root, changes: [{ path: copy, status: 'D' }], source: 'sync' })
    expect(taskRows(writer).map((row) => row.name)).toEqual(['Mine, edited'])
  })

  it('never indexes a copy or a file holding another id on a rebuild', () => {
    const { root, writer } = indexedVault()
    writeCopy(root, 'task_a 2.toml', 'Theirs (other device)')
    writeFileSync(join(root, 'task', 'task_b.toml'), serializeWorkspaceObject('task', taskRecordFixture({ id: 'task_a', name: 'Renamed elsewhere' }), { preserveUnknownFrom: null }))
    const result = writer.rebuild({ vaultId, root, head: null })
    expect(result.errors.map((error) => error.path)).toEqual([slashPath(join(root, 'task', 'task_b.toml'))])
    expect(taskRows(writer).map((row) => row.name)).toEqual(['Mine (this device)'])
    expectRowsMatchTheirFiles(writer, root)
  })
})

// D11 (VF13): a file in a kind's folder that is not an object is reported on a rebuild and on a
// change, never left out of every list silently; an Obsidian `---` note is refused as one.
describe('misnamed files and Obsidian notes are reported, never skipped silently (D11)', () => {
  it('reports a `---` note as an Obsidian note and any other misnamed file by its name', () => {
    const { root } = setup()
    const notes = normalObjectStorageConfigs.note.directory
    mkdirSync(join(root, notes), { recursive: true })
    writeFileSync(join(root, notes, 'My Idea.md'), '---\ntags: [idea]\n---\nAn idea.\n')
    writeFileSync(join(root, notes, 'note_a1b2c3d4.md'), '---\ntags: [idea]\n---\nNamed by an id.\n')
    writeFileSync(join(root, 'task', 'Shopping.toml'), 'name = "Milk"\n')
    writeFileSync(join(root, notes, 'README.md'), '# About this folder\n')
    const rebuilt = loadVaultIndexData(nodeVaultFileSource, root)
    const changed = loadVaultIndexPaths(nodeVaultFileSource, root, [{ path: `${notes}/My Idea.md`, status: 'A' }])
    const byName = (errors: readonly { path: string; message: string }[]) => Object.fromEntries(errors.map((error) => [error.path.split('/').pop(), error.message]))
    const rebuiltErrors = byName(rebuilt.errors)
    expect(Object.keys(rebuiltErrors).sort()).toEqual(['My Idea.md', 'Shopping.toml', 'note_a1b2c3d4.md'])
    expect(rebuiltErrors['My Idea.md']).toContain(yamlNoteRefusal)
    expect(rebuiltErrors['note_a1b2c3d4.md']).toContain(yamlNoteRefusal)
    expect(rebuiltErrors['Shopping.toml']).toBe('Shopping.toml is not named by an object id, so Poutine does not load it.')
    expect(byName(changed.errors)['My Idea.md']).toContain(yamlNoteRefusal)
    expect(readFileSync(join(root, notes, 'My Idea.md'), 'utf8')).toBe('---\ntags: [idea]\n---\nAn idea.\n')
  })
})

describe('a file in a subfolder of a kind folder is reported (lens-data 18)', () => {
  it.each([
    ['task/sub/task_b1c2d3e4.toml', 'task_b1c2d3e4.toml is in a subfolder of task/, so Poutine does not load it.'],
    ['note/assets/x.md', null],
    ['task/sub/notes.txt', null],
  ])('%s', (path, message) => {
    const { root } = setup()
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), 'name = "Milk"\n')
    const errors = loadVaultIndexData(nodeVaultFileSource, root).errors.filter((error) => error.path.endsWith(path))
    expect(errors.map((error) => error.message)).toEqual(message ? [message] : [])
  })
})

describe('what the index reads from the changed and listed files', () => {
  const root = '/vault'
  const task = (id: string) => serializeWorkspaceObject('task', taskRecordFixture({ id, name: id }), { preserveUnknownFrom: null })
  /** An in-memory vault: a path holds its text, or `{ error }` when reading it fails. */
  function source(files: Record<string, string | { error: string }>): VaultFileSource {
    return {
      isDirectory: () => true,
      list: () => Object.keys(files).map((path) => `${root}/${path}`),
      read: (path) => {
        const file = files[path.slice(root.length + 1)]
        if (file === undefined) return { missing: true }
        return typeof file === 'string' ? { text: file } : file
      },
    }
  }
  const load = (files: Record<string, string | { error: string }>, changes: { path: string; status: string }[]) => loadVaultIndexPaths(source(files), root, changes)
  const ids = (objects: readonly { id: string }[]) => objects.map((object) => object.id)

  it('reads a reported path with backslashes or leading slashes as vault-relative', () => {
    const result = load({ 'task/task_a.toml': task('task_a'), 'task/task_b.toml': task('task_b') }, [
      { path: 'task\\task_a.toml', status: 'M' },
      { path: '//task/task_b.toml', status: 'A' },
      { path: '/task/task_gone.toml', status: 'D' },
    ])
    expect(ids(result.objects)).toEqual(['task_a', 'task_b'])
    expect(result.deletedPaths).toEqual(['task/task_gone.toml'])
  })

  it('the last report of a path decides, and only a status that starts with D is a delete', () => {
    const files = { 'task/task_a.toml': task('task_a') }
    expect(ids(load(files, [{ path: 'task/task_a.toml', status: 'D' }, { path: 'task/task_a.toml', status: 'M' }]).objects)).toEqual(['task_a'])
    expect(load(files, [{ path: 'task/task_a.toml', status: 'M' }, { path: 'task/task_a.toml', status: 'D' }])).toMatchObject({ objects: [], deletedPaths: ['task/task_a.toml'] })
    expect(ids(load(files, [{ path: 'task/task_a.toml', status: 'MD' }]).objects)).toEqual(['task_a'])
    expect(load(files, [{ path: 'task/task_a.toml', status: 'DM' }]).deletedPaths).toEqual(['task/task_a.toml'])
  })

  it('a delete operation moves a file into the undo trash: the original leaves, the trash copy is never indexed', () => {
    const trash = '.poutine/delete-undo/1793656577067-op/moved/task/task_a.toml'
    const files = { [trash]: task('task_a') }
    const result = load(files, [{ path: 'task/task_a.toml', status: 'D' }, { path: trash, status: 'M' }])
    expect(result.objects).toEqual([])
    expect(result.deletedPaths).toContain('task/task_a.toml')
  })

  it('a removed copy brings its original back to be read, unless the original was reported too', () => {
    const files = { 'task/task_a.toml': task('task_a') }
    const copyGone = { path: 'task/task_a 2.toml', status: 'D' }
    expect(load(files, [copyGone])).toMatchObject({ deletedPaths: ['task/task_a 2.toml'] })
    expect(ids(load(files, [copyGone]).objects)).toEqual(['task_a'])
    expect(load(files, [copyGone, { path: 'task/task_a.toml', status: 'D' }])).toMatchObject({ objects: [], deletedPaths: ['task/task_a 2.toml', 'task/task_a.toml'] })
    // A changed copy, not a removed one, does not bring anything back.
    expect(ids(load(files, [{ path: 'task/task_a 2.toml', status: 'M' }]).objects)).toEqual([])
    // A removed file that is no copy brings nothing back either.
    expect(load(files, [{ path: 'task/task_b.toml', status: 'D' }])).toMatchObject({ objects: [], deletedPaths: ['task/task_b.toml'] })
  })

  it('a missing file is a delete, an unreadable one an error under its reported path, and other files are skipped', () => {
    const result = load({ 'task/task_b.toml': { error: 'denied' }, 'notes.txt': 'x' }, [
      { path: 'task/task_a.toml', status: 'M' },
      { path: '/task/task_b.toml', status: 'M' },
      { path: 'notes.txt', status: 'M' },
      { path: '../task/task_c.toml', status: 'M' },
      { path: '../task/task_d.toml', status: 'D' },
    ])
    expect(result.deletedPaths).toEqual(['task/task_a.toml'])
    expect(result.errors).toEqual([{ path: 'task/task_b.toml', message: 'denied' }])
    expect(result.objects).toEqual([])
    expect(result.chats).toEqual([])
  })

  it('reports text it cannot take as an error, with the reason', () => {
    const result = load({
      'task/task_a.toml': task('task_other'),
      'task/task_b.toml': 'no format line\n',
      'task/misnamed.toml': task('task_a'),
      'note/misnamed.md': '---\ntitle: x\n---\n',
    }, [
      { path: 'task/task_a.toml', status: 'M' },
      { path: 'task/task_b.toml', status: 'M' },
      { path: 'task/misnamed.toml', status: 'M' },
      { path: 'note/misnamed.md', status: 'M' },
    ])
    expect(result.objects).toEqual([])
    const messages = new Map(result.errors.map((error) => [error.path, error.message]))
    expect(messages.get('task/task_a.toml')).toContain('task_other')
    expect(messages.get('task/task_b.toml')).toBe('Unsupported object format.')
    expect(messages.get('task/misnamed.toml')).toContain('misnamed')
    expect(messages.get('note/misnamed.md')).toContain('YAML')
  })

  it('does not index an object filed under a non-workspace directory, or a loose file, or a .json that is not a chat', () => {
    const hidden = 'settings/task/task_a.toml'
    const loose = 'misc/loose.toml'
    const json = 'note/extra.json'
    const files = { [hidden]: task('task_a'), [loose]: task('task_loose'), [json]: '{', 'task/task_b.toml': task('task_b') }
    const changed = load(files, [
      { path: hidden, status: 'M' },
      { path: loose, status: 'M' },
      { path: json, status: 'M' },
      { path: 'task/task_b.toml', status: 'M' },
    ])
    expect(ids(changed.objects)).toEqual(['task_b'])
    expect(changed.chats).toEqual([])
    expect(changed.errors).toEqual([])
    expect(changed.deletedPaths).toEqual([])
    const full = loadVaultIndexData(source(files), root)
    expect(ids(full.objects)).toEqual(['task_b'])
    expect(full.errors).toEqual([])
  })

  it('ignores a leftover directory of a kind this build does not have, with no error (sources replace attachments, decision Q5)', () => {
    // The removed attachment kind's `attachment/` directory falls under this rule. No vault format bump.
    const leftover = 'widget/task_a.toml'
    const removedKind = 'attachment/attachment_a.toml'
    const files = { [leftover]: task('task_a'), [removedKind]: task('task_c'), 'task/task_b.toml': task('task_b') }
    const changed = load(files, [{ path: leftover, status: 'M' }, { path: removedKind, status: 'M' }, { path: 'task/task_b.toml', status: 'M' }])
    expect(ids(changed.objects)).toEqual(['task_b'])
    expect(changed.errors).toEqual([])
    const full = loadVaultIndexData(source(files), root)
    expect(ids(full.objects)).toEqual(['task_b'])
    expect(full.errors).toEqual([])
  })

  it('treats a copy status that starts with D as a removal, and a named note with no object format as unsupported', () => {
    const files = { 'task/task_a.toml': task('task_a'), 'note/note_plain.md': 'hello\n' }
    expect(ids(load(files, [{ path: 'task/task_a 2.toml', status: 'DM' }]).objects)).toEqual(['task_a'])
    expect(load(files, [{ path: 'note/note_plain.md', status: 'M' }]).errors).toEqual([{ path: 'note/note_plain.md', message: 'Unsupported object format.' }])
  })

  it('a full load hands each chunk to onChunk and keeps nothing; without it the result holds every object', () => {
    const files = { 'task/task_a.toml': task('task_a'), 'task/task_b.toml': task('task_b'), 'task/task_c.toml': task('task_c'), 'notes.txt': 'x' }
    const chunks: string[][] = []
    const result = loadVaultIndexData(source(files), root, { chunkSize: 2, onChunk: (objects) => chunks.push(ids(objects)) })
    expect(chunks).toEqual([['task_a', 'task_b'], ['task_c']])
    expect(result.objects).toEqual([])
    expect(ids(loadVaultIndexData(source(files), root).objects)).toEqual(['task_a', 'task_b', 'task_c'])
    const single: string[][] = []
    loadVaultIndexData(source(files), root, { chunkSize: 0, onChunk: (objects) => single.push(ids(objects)) })
    expect(single).toEqual([['task_a'], ['task_b'], ['task_c']])
    const none: string[][] = []
    loadVaultIndexData(source({ 'task/task_a.toml': { error: 'denied' } }), root, { onChunk: (objects) => none.push(ids(objects)) })
    expect(none).toEqual([])
  })
})

describe('a chat is indexed with its text from the messages file', () => {
  const root = '/vault'
  const chatId = 'chat_260509_120000_0a0a'
  const chatJson = JSON.stringify({ format: 'poutine.chat.v1', id: chatId, title: 'Chat', createdAt: '2026-05-09T12:00:00.000Z', updatedAt: '2026-05-09T12:00:00.000Z', messages: [] })
  const line = (id: string, text: string) => JSON.stringify({ id, role: 'user', content: [{ type: 'text', text }], createdAt: '2026-05-09T12:00:00.000Z', status: { type: 'complete', reason: 'stop' } })
  const sourceOf = (files: Record<string, string>): VaultFileSource => ({
    isDirectory: () => true,
    list: () => Object.keys(files).map((path) => `${root}/${path}`),
    read: (path) => {
      const file = files[path.slice(root.length + 1)]
      return file === undefined ? { missing: true } : { text: file }
    },
  })
  const jsonPath = `chat/${chatId}.json`
  const jsonlPath = `chat/${chatId}.jsonl`
  const textOf = (files: Record<string, string>, changes: { path: string; status: string }[] = [{ path: jsonPath, status: 'M' }]) =>
    loadVaultIndexPaths(sourceOf(files), root, changes).chats.map((chat) => chat.messageText)

  it('a chat\'s row text comes from its .jsonl', () => {
    const files = { [jsonPath]: chatJson, [jsonlPath]: `${line('msg_1', 'launch checklist')}\n${line('msg_2', 'friday')}\n` }
    expect(textOf(files)).toEqual(['launch checklist friday'])
    expect(loadVaultIndexData(sourceOf(files), root).chats.map((chat) => chat.messageText)).toEqual(['launch checklist friday'])
  })

  it('a torn line loses that line only', () => {
    expect(textOf({ [jsonPath]: chatJson, [jsonlPath]: `${line('msg_1', 'kept')}\n{"id":"msg_2","ro\n${line('msg_3', 'also kept')}\n` })).toEqual(['kept also kept'])
  })

  it('a missing .jsonl gives empty text, not an error', () => {
    const result = loadVaultIndexPaths(sourceOf({ [jsonPath]: chatJson }), root, [{ path: jsonPath, status: 'M' }])
    expect(result.errors).toEqual([])
    expect(result.chats.map((chat) => chat.messageText)).toEqual([''])
  })

  it('a .jsonl changed alone reindexes the chat', () => {
    expect(textOf({ [jsonPath]: chatJson, [jsonlPath]: `${line('msg_1', 'arrived alone')}\n` }, [{ path: jsonlPath, status: 'M' }])).toEqual(['arrived alone'])
  })

  it('a .jsonl that cannot be read leaves the chat text empty and is not an error', () => {
    const files: Record<string, string | { error: string }> = { [jsonPath]: chatJson, [jsonlPath]: { error: 'denied' } }
    const denied: VaultFileSource = {
      isDirectory: () => true,
      list: () => Object.keys(files).map((path) => `${root}/${path}`),
      read: (path) => {
        const file = files[path.slice(root.length + 1)]
        if (file === undefined) return { missing: true }
        return typeof file === 'string' ? { text: file } : file
      },
    }
    const result = loadVaultIndexPaths(denied, root, [{ path: jsonPath, status: 'M' }])
    expect(result.errors).toEqual([])
    expect(result.chats.map((chat) => chat.messageText)).toEqual([''])
  })

  it('a removed .jsonl does not reindex the chat, and a deleted chat stays deleted when its .jsonl changes', () => {
    const files = { [jsonPath]: chatJson, [jsonlPath]: `${line('msg_1', 'still here')}\n` }
    const removed = loadVaultIndexPaths(sourceOf(files), root, [{ path: jsonlPath, status: 'D' }])
    expect(removed.chats).toEqual([])
    expect(removed.deletedPaths).toEqual([jsonlPath])
    const deletedChat = loadVaultIndexPaths(sourceOf(files), root, [{ path: jsonPath, status: 'D' }, { path: jsonlPath, status: 'M' }])
    expect(deletedChat.chats).toEqual([])
    expect(deletedChat.deletedPaths).toContain(jsonPath)
  })

  it('a .jsonl that is not a chat file does not pull a sibling .json', () => {
    const odd = 'note/extra.jsonl'
    const result = loadVaultIndexPaths(sourceOf({ [odd]: 'x\n' }), root, [{ path: odd, status: 'M' }])
    expect(result.chats).toEqual([])
    expect(result.objects).toEqual([])
    expect(result.deletedPaths).toEqual([])
    expect(result.errors).toEqual([])
  })
})
