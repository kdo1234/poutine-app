import { describe, expect, it } from 'vitest'

import {
  chatIdFromPath,
  chatMessagesPathForId,
  chatMetadataPath,
  configuredObjectReferencePattern,
  isConfiguredObjectId,
  isObjectFolderNoteFile,
  objectCopyFromPath,
  objectFileIdentityError,
  objectIdFromPath,
  objectIdPrefixForKind,
  objectPathForId,
  objectRelativePath,
  normalObjectStorageConfigs,
} from './objectStorage'
import { objectKindForId, objectKinds } from './objectKindConfig'

describe('objectStorage', () => {
  it('derives canonical prefixes from object kinds', () => {
    for (const kind of objectKinds) {
      expect(objectIdPrefixForKind(kind)).toBe(kind)
      expect(normalObjectStorageConfigs[kind]).toMatchObject({
        kind,
        directory: kind,
        idPrefix: kind,
      })
    }
  })

  it('round-trips canonical object paths', () => {
    const ids = {
      person: 'person_alex',
      project: 'project_abcd1234',
      task: 'task_sample1234',
      note: 'note_qggkscfx',
      transcript: 'transcript_260621_0935',
      paper: 'paper_1wjyo4gf',
      source: 'source_1wjyo4gf',
    } as const

    for (const [kind, id] of Object.entries(ids)) {
      const path = objectPathForId(kind as keyof typeof ids, id)
      expect(path).toBe(`${kind}/${id}.${kind === 'note' ? 'md' : 'toml'}`)
      expect(objectIdFromPath(path)).toEqual({ kind, id })
      expect(objectKindForId(id)).toBe(kind)
    }
  })

  it('rejects old plural paths and old prefixes in normal runtime paths', () => {
    expect(objectIdFromPath('projects/project_abc123.toml')).toBeNull()
    expect(objectIdFromPath('tasks/task_sample1234.toml')).toBeNull()
    expect(objectIdFromPath('chats/chat_260621_093526_0a0a.json')).toBeNull()
    expect(isConfiguredObjectId('proj_sample_old')).toBe(false)
    expect(isConfiguredObjectId('trans_daily')).toBe(false)
    expect(isConfiguredObjectId('doc_contract')).toBe(false)
    expect(isConfiguredObjectId('page_abc123')).toBe(false)
  })

  // SD2: the identity rule. Only `${id}.${ext}` with a canonical id is the object; a cloud
  // or Finder copy names its original and is never the object.
  it.each([
    ['task/task_a 2.toml', { kind: 'task', id: 'task_a' }],
    ['task/task_a copy.toml', { kind: 'task', id: 'task_a' }],
    ['/vault/task/task_a (Sample conflicted copy 2026-10-01).toml', { kind: 'task', id: 'task_a' }],
    ['note/note_qggkscfx 3.md', { kind: 'note', id: 'note_qggkscfx' }],
  ])('treats %s as a copy of its original, never the object', (path, original) => {
    expect(objectIdFromPath(path)).toBeNull()
    expect(objectCopyFromPath(path)).toEqual(original)
  })

  it.each(['task/task_a.toml', 'task/Task_A.toml', 'task/task_a.md', 'task/sub/task_a 2.toml', 'mytask/task_a 2.toml', 'task/readme.toml', 'task/task_a-2.toml'])(
    'names no copy for %s',
    (path) => expect(objectCopyFromPath(path)).toBeNull(),
  )

  it.each([
    ['task/README.md', true], ['task/readme.toml', true], ['note/LICENSE.md', true], ['task/CHANGELOG-old.md', true],
    ['task/._task_a.toml', true], ['/vault/task/.hidden.toml', true],
    ['task/task_a.toml', false], ['task/readmeplease.toml', false], ['project/project_Client Portal.toml', false], ['task/notes.md', false],
  ])('%s is a note about the folder or a hidden file: %s', (path, note) => {
    expect(isObjectFolderNoteFile(path)).toBe(note)
  })

  it('rejects a file whose name is not a canonical id and a file holding another id', () => {
    expect(objectIdFromPath('task/Task_A.toml')).toBeNull()
    expect(objectIdFromPath('mytask/task_a.toml')).toBeNull()
    expect(objectIdFromPath('/vault/task/task_a.toml')).toEqual({ kind: 'task', id: 'task_a' })
    expect(objectFileIdentityError('task/task_a.toml', 'task_a')).toBeNull()
    expect(objectFileIdentityError('task/task_b.toml', 'task_a')).toMatch(/named task_b but holds task_a/u)
  })

  it('uses chat metadata and message path helpers for chat files', () => {
    const id = 'chat_260621_093526_0a0a'
    expect(chatMetadataPath(id)).toBe('chat/chat_260621_093526_0a0a.json')
    expect(chatMessagesPathForId(id)).toBe('chat/chat_260621_093526_0a0a.jsonl')
    expect(chatIdFromPath('chat/chat_260621_093526_0a0a.json')).toBe(id)
    expect(chatIdFromPath('chat/chat_260621_093526_0a0a.jsonl')).toBe(id)
    expect(chatIdFromPath('chats/chats_260621_093526.json')).toBeNull()
  })

  it('builds object reference matching from configured prefixes', () => {
    const pattern = configuredObjectReferencePattern()
    const text = 'task_sample1234 note_qggkscfx project_abcd1234 chat_260621_093526_0a0a page_abc123 project_inbox'
    expect([...text.matchAll(pattern)].map((match) => match[1])).toEqual([
      'task_sample1234',
      'note_qggkscfx',
      'project_abcd1234',
      'chat_260621_093526_0a0a',
      'project_inbox',
    ])
  })

  // Y14: a path is built only from a valid id of that kind.
  it.each([
    ['note', 'note_a1', 'note/note_a1.md'],
    ['note', 'task_a1', ''],
    ['note', 'note_../../settings', ''],
    ['note', 'note_A', ''],
    ['chat', 'chat_261024_101500', ''],
  ])('objectRelativePath(%s, %s) is %j', (kind, id, path) => {
    expect(objectRelativePath(kind, id)).toBe(path)
  })
})

describe('storage configs follow the object schemas', () => {
  it('stores every kind in its schema vaultDirectory with its schema file extension', async () => {
    const { objectSchemas } = await import('./objectSchemas')
    const { normalObjectStorageConfigs } = await import('./objectStorage')
    for (const schema of Object.values(objectSchemas)) {
      const config = normalObjectStorageConfigs[schema.kind as keyof typeof normalObjectStorageConfigs]
      expect(config, schema.kind).toBeDefined()
      expect(config.directory, schema.kind).toBe(schema.vaultDirectory)
      expect(config.fileExtension, schema.kind).toBe(schema.fileExtension)
    }
  })
})
