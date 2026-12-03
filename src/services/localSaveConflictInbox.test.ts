import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { contentRevision } from '../domain/contentRevision'
import { clearLocalSaveConflict, conflictInboxRelativePath, localSaveConflictCopyPath, recordLocalSaveConflict } from './localSaveConflictInbox'
import { checkVaultWritePrecondition } from './vaultWritePrecondition'

const inboxPath = `/vault/${conflictInboxRelativePath}`
const helperEntry = { id: 'sync:task/a.toml', objectPath: 'task/a.toml', objectType: 'task', device: 'Mac', autoMergedFields: [], pendingFields: ['name'], lifecycle: 'temporary', detectedAt: '2026-10-13T05:55:29.123Z' }
const input = { kind: 'note' as const, objectId: 'note_1', relativePath: 'note/note_1.md', diskContent: 'disk', localContent: 'local' }

function install(files: Map<string, string>, beforeConditionalWrite?: () => void) {
  const writeFile = vi.fn(async (path: string, content: string) => { files.set(path, content); return { ok: true as const } })
  const writeFileIfUnchanged = vi.fn(async (path: string, content: string, expected: string | null) => {
    beforeConditionalWrite?.()
    const check = checkVaultWritePrecondition(files.get(path) ?? null, expected)
    if (!check.ok) return check
    files.set(path, content)
    return { ok: true as const }
  })
  Object.defineProperty(window, 'poutine', {
    configurable: true,
    value: {
      readFile: vi.fn(async (path: string) => {
        const text = files.get(path)
        if (text === undefined) throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
        return text
      }),
      writeFile,
      writeFileIfUnchanged,
      deleteFile: vi.fn(async () => ({ ok: true as const })),
    },
  })
  return { writeFile, writeFileIfUnchanged }
}

afterEach(() => { Reflect.deleteProperty(window, 'poutine') })

describe('the shared conflict inbox is never rewritten from an unknown state (STORE-4, READ-2)', () => {
  it('a missing inbox starts empty', async () => {
    const files = new Map<string, string>()
    install(files)
    await recordLocalSaveConflict('/vault', input)
    expect(JSON.parse(files.get(inboxPath) ?? '[]')).toEqual([expect.objectContaining({ id: 'local-save:note/note_1.md', entryKind: 'local-save' })])
  })

  it('an inbox that does not parse aborts the record and the clear, leaving the file as it was', async () => {
    const files = new Map([[inboxPath, '[{"id": "sync:task/a.toml", truncated']])
    install(files)
    await expect(recordLocalSaveConflict('/vault', input)).rejects.toThrow()
    await expect(clearLocalSaveConflict('/vault', 'note/note_1.md')).rejects.toThrow()
    expect(files.get(inboxPath)).toBe('[{"id": "sync:task/a.toml", truncated')
  })

  it('keeps an entry the sync helper added between the read and the write (compare-before-write)', async () => {
    const files = new Map([[inboxPath, '[]\n']])
    let helperWrote = false
    install(files, () => {
      if (helperWrote) return
      helperWrote = true
      files.set(inboxPath, `${JSON.stringify([helperEntry], null, 2)}\n`)
    })
    await recordLocalSaveConflict('/vault', input)
    const entries = JSON.parse(files.get(inboxPath) ?? '[]') as Array<{ id: string }>
    expect(entries.map((entry) => entry.id)).toEqual(['sync:task/a.toml', 'local-save:note/note_1.md'])
    expect(contentRevision(files.get(inboxPath) ?? '')).toBeTruthy()
  })
})

describe('a local-save conflict copy carries each side as git stores it (SY1)', () => {
  it('records the blob OID git gives each side, so the inbox keeps a side only while the file is that blob', async () => {
    const files = new Map<string, string>()
    install(files)
    await recordLocalSaveConflict('/vault', { ...input, baseContent: 'base' })
    const copy = JSON.parse(files.get(`/vault/${localSaveConflictCopyPath(input.relativePath)}`) ?? '{}') as Record<string, { blobOid: string; size: number; binary: boolean; deleted: boolean }>
    const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'
    const gitOid = (text: string) => execFileSync(gitBin, ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).trim()
    expect(copy.localSide).toEqual({ blobOid: gitOid('disk'), size: 4, binary: false, deleted: false })
    expect(copy.remoteSide).toEqual({ blobOid: gitOid('local'), size: 5, binary: false, deleted: false })
    expect(copy.baseSide?.blobOid).toBe(gitOid('base'))
  })
})
