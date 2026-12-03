// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { hardenedGitEnv } from '../../electron/gitCommand'
import { runGit, runGitBytes } from '../../electron/commandRunner'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import {
  chatJsonDirtyPathsFromStatus,
  chatJsonDirtyPathsFromStatusZ,
  dirtyCommittablePathsFromStatusZ,
  changedPathsFromGitNameOnly,
  committableRelativePath,
  dirtyCommittablePathsFromStatus,
  gitHistoryPageFromEntries,
  gitHistoryRelativePath,
  gitStderrFailure,
  isCommittableGitStatusPath,
  objectGitHistoryLogArgs,
  parseGitStatusPath,
  parseObjectGitHistory,
  objectGitVersionAnswer,
  readObjectGitVersion,
  poutineGitCommitMessage,
  vaultGitHistoryLogArgs,
  workspaceGitCommitIdentityFromSettings,
  workspaceAutocommitSummary,
  workspaceGitIgnoreContent,
} from '../../electron/workspaceGit'
import commitMessageFixtures from '../../shared/commit-message-fixtures.json' with { type: 'json' }
import { historyDeletedRevisionReason, objectGitFailureMessage } from '../domain/objectHistoryRestore'
import { useTempDirs } from '../test/tempDirs'
import { at } from '../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

function withTempGitRepo(run: (root: string) => void | Promise<void>): void | Promise<void> {
  const root = temp.make('poutine-history-')
  const cleanup = () => rmSync(root, { recursive: true, force: true })
  let result: void | Promise<void>
  try {
    git(root, 'init', '--initial-branch=main')
    git(root, 'config', 'user.name', 'Poutine Test')
    git(root, 'config', 'user.email', 'poutine@test.local')
    result = run(root)
  } catch (error) {
    cleanup()
    throw error
  }
  if (result instanceof Promise) return result.finally(cleanup)
  cleanup()
}

/** The main process's git runners (electron/main.ts readGitObjectVersion). */
const mainGit = { text: runGit, bytes: runGitBytes }

const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'

function git(root: string, ...args: string[]) {
  return execFileSync(gitBin, args, { cwd: root, encoding: 'utf8', env: hardenedGitEnv(process.env) }).trim()
}

function commitFile(root: string, path: string, content: string | Buffer, message: string) {
  const absolute = join(root, path)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, content)
  git(root, 'add', path)
  git(root, 'commit', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

function revisionsFromVaultLog(root: string, request: { limit?: number; cursor?: string } = {}) {
  return git(root, ...vaultGitHistoryLogArgs(request))
    .split('\x1e')
    .map((block) => at(block.trim().split('\x1f'), 0))
    .filter(Boolean)
}

function revisionsFromObjectLog(root: string, path: string, request: { limit?: number; cursor?: string } = {}) {
  return parseObjectGitHistory(git(root, ...objectGitHistoryLogArgs(path, request)), path).map((entry) => entry.revision)
}

describe('workspace git commit paths', () => {
  it('writes the canonical .gitignore byte-identical to PoutineGitCore VaultGitignore', () => {
    // MUST stay identical to swift VaultGitignore.canonicalContent (gitignore:check
    // regenerates that file from the same exclusion list). If the two diverge, every
    // first sync between iOS and desktop hits a .gitignore add/add conflict that
    // rejects the whole bundle, so no files transfer. Directory roots are anchored.
    const swift = readFileSync(join(import.meta.dirname, '../../swift/PoutineGitCore/Sources/PoutineGitCore/VaultGitignore.generated.swift'), 'utf8')
    const lines = [...swift.matchAll(/^\s+("(?:\\.|[^"\\])*"),$/gm)].map((match) => JSON.parse(at(match, 1)) as string)
    expect(workspaceGitIgnoreContent).toBe(`${lines.join('\n')}\n`)
    expect(lines).toContain('/[Ll][Oo][Gg][Ss]/')
    expect(lines).toContain('/[Cc][Aa][Cc][Hh][Ee]/')
    expect(lines).not.toContain('logs/')
    expect(lines).not.toContain('cache/')
  })

  it('never commits a .gitattributes (SEC-6: libgit2 checkout would honour it)', () => {
    expect(committableRelativePath('/vault', '/vault/.gitattributes')).toBe('')
    expect(committableRelativePath('/vault', '/vault/note/.gitattributes')).toBe('')
  })

  it('treats saved chat JSON files as committable vault files', () => {
    expect(committableRelativePath('/vault', '/vault/chat/chat_260524_074404_0a0a.json')).toBe('chat/chat_260524_074404_0a0a.json')
  })

  it('rejects paths outside the vault or named by the vault exclusions', () => {
    expect(committableRelativePath('/vault', '/other/chat/chat.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/index.sqlite')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/logs/2026-05-25.log')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/usage/usage-2026-05.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/cache/model-warmup.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/diagnostics/sync.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/logs/2026-05-25.log')).toBe('')
    expect(committableRelativePath('/vault', '/vault/cache/search.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/diagnostics/export.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/warmup/model.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/sync/pairing-trust.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.poutine/sync-state.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/settings/app-settings.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/settings/session-state.json')).toBe('')
    expect(committableRelativePath('/vault', '/vault/.gitignore')).toBe('.gitignore')
  })

  it('normalizes history paths for git object reads', () => {
    expect(gitHistoryRelativePath('/vault', '/vault/chat/chat_123.json')).toBe('chat/chat_123.json')
  })

  it('pages vault history newest-first without duplicating the cursor commit', () => withTempGitRepo((root) => {
    const oldest = commitFile(root, 'a.toml', 'a1', 'oldest')
    const middle = commitFile(root, 'b.toml', 'b1', 'middle')
    const newest = commitFile(root, 'c.toml', 'c1', 'newest')

    const firstPageRaw = revisionsFromVaultLog(root, { limit: 2 })
    const firstPage = gitHistoryPageFromEntries(firstPageRaw.map((revision) => ({ revision })), { limit: 2 })
    expect(firstPage.entries.map((entry) => entry.revision)).toEqual([newest, middle])
    expect(firstPage.hasMore).toBe(true)
    expect(firstPage.nextCursor).toBe(middle)

    const olderPageRaw = revisionsFromVaultLog(root, { limit: 2, cursor: firstPage.nextCursor })
    expect(vaultGitHistoryLogArgs({ limit: 2, cursor: firstPage.nextCursor })).not.toContain('--skip=2')
    const olderPage = gitHistoryPageFromEntries(olderPageRaw.map((revision) => ({ revision })), { limit: 2, cursor: firstPage.nextCursor })
    expect(olderPage.entries.map((entry) => entry.revision)).toEqual([oldest])
    expect(olderPage.entries.map((entry) => entry.revision)).not.toContain(middle)
  }))

  it('uses cursor pagination across merge commits', () => withTempGitRepo((root) => {
    const base = commitFile(root, 'base.toml', 'base', 'base')
    git(root, 'checkout', '-b', 'side')
    const side = commitFile(root, 'side.toml', 'side', 'side')
    git(root, 'checkout', 'main')
    const main = commitFile(root, 'main.toml', 'main', 'main')
    git(root, 'merge', '--no-ff', 'side', '-m', 'merge side')
    const merge = git(root, 'rev-parse', 'HEAD')

    const firstPageRaw = revisionsFromVaultLog(root, { limit: 2 })
    const firstPage = gitHistoryPageFromEntries(firstPageRaw.map((revision) => ({ revision })), { limit: 2 })
    expect(firstPage.entries[0]?.revision).toBe(merge)
    expect(firstPage.entries.map((entry) => entry.revision)).toContain(main)
    expect(firstPage.hasMore).toBe(true)

    const olderPageRaw = revisionsFromVaultLog(root, { limit: 10, cursor: firstPage.nextCursor })
    const olderPage = gitHistoryPageFromEntries(olderPageRaw.map((revision) => ({ revision })), { limit: 10, cursor: firstPage.nextCursor })
    expect(olderPage.entries.map((entry) => entry.revision)).not.toContain(firstPage.nextCursor)
    expect(new Set([...firstPage.entries.map((entry) => entry.revision), ...olderPage.entries.map((entry) => entry.revision)])).toEqual(new Set([merge, main, side, base]))
  }))

  it('follows renamed file history when paging older object commits', () => withTempGitRepo((root) => {
    const created = commitFile(root, 'note/old.md', 'one', 'create old note')
    git(root, 'mv', 'note/old.md', 'note/new.md')
    git(root, 'commit', '-m', 'rename note')
    const renamed = git(root, 'rev-parse', 'HEAD')
    const updated = commitFile(root, 'note/new.md', 'two', 'update new note')

    const firstPageRaw = revisionsFromObjectLog(root, 'note/new.md', { limit: 1 })
    const firstPage = gitHistoryPageFromEntries(firstPageRaw.map((revision) => ({ revision })), { limit: 1 })
    expect(firstPage.entries.map((entry) => entry.revision)).toEqual([updated])
    expect(firstPage.hasMore).toBe(true)

    const secondPageRaw = revisionsFromObjectLog(root, 'note/new.md', { limit: 2, cursor: firstPage.nextCursor })
    const secondPage = gitHistoryPageFromEntries(secondPageRaw.map((revision) => ({ revision })), { limit: 2, cursor: firstPage.nextCursor })
    expect(secondPage.entries.map((entry) => entry.revision)).toEqual([renamed, created])
    expect(secondPage.entries.map((entry) => entry.revision)).not.toContain(updated)
  }))

  // FR83 (feature review batch 3, HR1): the History list is `git log --follow`, so it lists the
  // commit that deleted the file and every commit from before a rename. Neither may load as an
  // empty version (Restore would write it over the object).
  it('labels the commit that deleted the file and reads every older revision\'s real content (FR83 delete probe)', () => withTempGitRepo(async (root) => {
    const v1 = commitFile(root, 'note/note_hr.md', 'Version one', 'v1')
    const v2 = commitFile(root, 'note/note_hr.md', 'Version two', 'v2')
    git(root, 'rm', '-q', 'note/note_hr.md')
    git(root, 'commit', '-m', 'delete')
    const deletion = git(root, 'rev-parse', 'HEAD')
    const v3 = commitFile(root, 'note/note_hr.md', 'Version three', 'recreated')

    const history = parseObjectGitHistory(git(root, ...objectGitHistoryLogArgs('note/note_hr.md')), 'note/note_hr.md')
    expect(history.map((entry) => [entry.revision, entry.deleted ?? false])).toEqual([[v3, false], [deletion, true], [v2, false], [v1, false]])
    expect(await readObjectGitVersion(mainGit, root, 'note/note_hr.md', v2)).toEqual({ ok: true, content: 'Version two' })
    expect(await readObjectGitVersion(mainGit, root, 'note/note_hr.md', v1)).toEqual({ ok: true, content: 'Version one' })
    expect(await readObjectGitVersion(mainGit, root, 'note/note_hr.md', deletion)).toEqual({ ok: false, reason: 'deleted-revision' })
    expect(objectGitFailureMessage({ reason: 'deleted-revision' })).toBe(historyDeletedRevisionReason)
  }))

  // S4: `git show` of a binary file decoded as text, and a History restore wrote that text over
  // the file's bytes. A version is read as bytes, and only UTF-8 text without a NUL is text.
  it.each([
    ['a PNG', 'attachment/photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0xfe])],
    ['Latin-1 text', 'note/latin1.md', Buffer.from('caf\xe9 cr\xe8me\n', 'latin1')],
  ])('reads %s version as a binary file with its size and exact bytes, never as decoded text', (_label, path, bytes) => withTempGitRepo(async (root) => {
    const revision = commitFile(root, path, bytes, 'binary')
    commitFile(root, path, Buffer.from('later\n'), 'later')
    const version = await readObjectGitVersion(mainGit, root, path, revision)
    expect(version).toEqual({ ok: true, binary: { byteCount: bytes.byteLength }, bytes })
    // The renderer gets the size only; the bytes stay in main for a restore.
    expect(objectGitVersionAnswer(version)).toEqual({ ok: true, binary: { byteCount: bytes.byteLength } })
  }))

  it('reads a large UTF-8 version whole: no character is split where git\'s output arrives in pieces', () => withTempGitRepo(async (root) => {
    const text = `${'é€ 😀 '.repeat(60_000)}\n`
    const revision = commitFile(root, 'note/long.md', text, 'long')
    expect(await readObjectGitVersion(mainGit, root, 'note/long.md', revision)).toEqual({ ok: true, content: text })
  }))

  it('reads a revision from before a rename by its old path, and never answers empty content (FR83 rename probe)', () => withTempGitRepo(async (root) => {
    const v1 = commitFile(root, 'note/old.md', 'Old one', 'create')
    const v2 = commitFile(root, 'note/old.md', 'Old two', 'edit')
    git(root, 'mv', 'note/old.md', 'note/new.md')
    git(root, 'commit', '-m', 'rename')
    const renamed = git(root, 'rev-parse', 'HEAD')
    const v3 = commitFile(root, 'note/new.md', 'New three', 'edit new')

    const history = parseObjectGitHistory(git(root, ...objectGitHistoryLogArgs('note/new.md')), 'note/new.md')
    expect(history.map((entry) => [entry.revision, entry.relativePath])).toEqual([[v3, 'note/new.md'], [renamed, 'note/new.md'], [v2, 'note/old.md'], [v1, 'note/old.md']])
    expect(await readObjectGitVersion(mainGit, root, 'note/new.md', v1)).toEqual({ ok: true, content: 'Old one' })
    expect(await readObjectGitVersion(mainGit, root, 'note/new.md', v2)).toEqual({ ok: true, content: 'Old two' })
    expect(await readObjectGitVersion(mainGit, root, 'note/new.md', renamed)).toEqual({ ok: true, content: 'Old two' })
    const other = commitFile(root, 'note/other.md', 'Other', 'unrelated')
    expect(await readObjectGitVersion(mainGit, root, 'note/new.md', other)).toEqual({ ok: false, reason: 'not-in-history', revision: other })
    expect(objectGitFailureMessage({ reason: 'not-in-history', revision: other })).toBe(`Revision ${other.slice(0, 8)} is not in this file's history.`)
  }))

  it('keeps deleted chat status paths eligible for autocommit staging', () => {
    const path = parseGitStatusPath(' D chat/chat_260524_074404_0a0a.json')
    expect(path).toBe('chat/chat_260524_074404_0a0a.json')
    expect(isCommittableGitStatusPath(path)).toBe(true)
  })

  it('extracts dirty committable paths from porcelain status', () => {
    expect(dirtyCommittablePathsFromStatus([
      ' M task/task_abc.toml',
      '?? chat/chat_260524_074404_0a0a.json',
      '?? .gitignore',
      '?? .poutine/index.sqlite',
      '?? .poutine/index.sqlite-wal',
      '?? .poutine/usage/usage.json',
      '?? .poutine/cache/model-warmup.json',
      '?? .poutine/diagnostics/export.json',
      '?? .poutine/logs/2026-05-25.log',
      '?? logs/2026-05-25.log',
      '?? cache/search.json',
      '?? diagnostics/export.json',
      '?? warmup/model.json',
      '?? sync-temp/incoming.bundle',
      '?? .poutine/sync/pairing-trust.json',
      '?? .poutine/sync-state.json',
      '?? settings/app-settings.json',
      '?? settings/session-state.json',
      ' D note/note_abc.md',
    ].join('\n'))).toEqual([
      'task/task_abc.toml',
      'chat/chat_260524_074404_0a0a.json',
      '.gitignore',
      'note/note_abc.md',
    ])
  })

  it('uses the destination path for renamed files and normalizes quoted git paths', () => {
    expect(parseGitStatusPath('R  task/old.toml -> task/new.toml')).toBe('task/new.toml')
    expect(parseGitStatusPath(' M "note/note with spaces.md"')).toBe('note/note with spaces.md')
    expect(dirtyCommittablePathsFromStatus([
      'R  task/old.toml -> task/new.toml',
      ' M "note/note with spaces.md"',
      '?? .poutine/index.sqlite.tmp',
      '?? .poutine/tmp/reindex.tmp',
      '?? .poutine/warmup/model.json',
      '?? .poutine/sync/pairing-trust.json',
      '?? .poutine/sync-state.json',
    ].join('\n'))).toEqual([
      'task/new.toml',
      'note/note with spaces.md',
    ])
  })

  it('tracks every file type and hidden path the exclusions do not name (SY4: one policy)', () => {
    expect(dirtyCommittablePathsFromStatus([
      '?? settings/settings.yaml',
      '?? settings/app-settings.json',
      '?? settings/session-state.json',
      '?? model-comparisons/run.json',
      '?? assets/image.png',
      '?? attachment/report.pdf',
      '?? .hidden/notes.md',
      '?? note/.draft.md',
      '?? logs/2026-05-25.log',
      '?? usage/usage-2026-05.json',
      '?? cache/search.json',
      '?? diagnostics/export.json',
      '?? .poutine/logs/2026-05-25.log',
      '?? .poutine/diagnostics/export.json',
      '?? evals/.DS_Store',
    ].join('\n'))).toEqual([
      'settings/settings.yaml',
      'model-comparisons/run.json',
      'assets/image.png',
      'attachment/report.pdf',
      '.hidden/notes.md',
      'note/.draft.md',
    ])
    expect(isCommittableGitStatusPath('.poutine/sync-state.json')).toBe(false)
    expect(isCommittableGitStatusPath('.gitignore')).toBe(true)
  })

  it('reads porcelain -z paths without the quoting newline status would apply', () => {
    const status = [
      ' M note/say "hi".md',
      '?? chat/chat_260516_153727_0a0a.json',
      'R  task/old.toml',
      'task/new file.toml',
      '?? logs/2026-05-25.log',
    ].join('\0') + '\0'
    expect(dirtyCommittablePathsFromStatusZ(status)).toEqual([
      'note/say "hi".md',
      'chat/chat_260516_153727_0a0a.json',
      'task/new file.toml',
    ])
    expect(chatJsonDirtyPathsFromStatusZ(status)).toEqual(['chat/chat_260516_153727_0a0a.json'])
  })

  it('finds uncommitted chat json files for chat autocommit sweeps', () => {
    expect(chatJsonDirtyPathsFromStatus([
      '?? chat/chat_260516_153727_0a0a.json',
      ' M chat/chat_260525_153030_0a0a.json',
      '?? logs/2026-05-25.json',
      '?? .poutine/logs/2026-05-25.json',
      '?? chat/assets/not-a-chat.txt',
    ].join('\n'))).toEqual([
      'chat/chat_260516_153727_0a0a.json',
      'chat/chat_260525_153030_0a0a.json',
    ])
  })


  it('summarizes autocommit messages from actual staged paths', () => {
    const stagedPaths = changedPathsFromGitNameOnly([
      'chat/chat_260530_211626_0a0a.json',
      '',
    ].join('\n'))

    expect(stagedPaths).toEqual([
      'chat/chat_260530_211626_0a0a.json',
    ])
    expect(workspaceAutocommitSummary(stagedPaths)).toBe('chat/chat_260530_211626_0a0a.json')
    expect(workspaceAutocommitSummary(['task/task_12345678.toml'])).toBe('task/task_12345678.toml')
  })

  it('reads the git stderr failures callers branch on: a path missing in a historical revision, a repository with no commits', () => {
    expect(gitStderrFailure("fatal: path 'task/task_vt3dz423.toml' exists on disk, but not in '0a4ebf923b66e504fb9f4014ec744d72c3293e0d'")).toBe('path-not-in-revision')
    expect(gitStderrFailure("fatal: path 'task/task_new.toml' does not exist in '0a4ebf9'")).toBe('path-not-in-revision')
    expect(gitStderrFailure("fatal: bad object 0a4ebf923b66e504fb9f4014ec744d72c3293e0d")).toBeNull()
    expect(gitStderrFailure("fatal: your current branch 'main' does not have any commits yet")).toBe('no-commits')
  })

  it('uses the saved Poutine device identity for git commit metadata', () => {
    expect(workspaceGitCommitIdentityFromSettings({
      bluetoothDeviceIdentity: {
        deviceId: '36A520E9-7F47-4EE8-BC03-379D6A4C2DBD',
        deviceName: "Alex's iPad",
      },
    })).toEqual({
      name: "Poutine Alex's iPad",
      email: '36a520e9-7f47-4ee8-bc03-379d6a4c2dbd@poutine.local',
      deviceId: '36a520e9-7f47-4ee8-bc03-379d6a4c2dbd',
      deviceName: "Alex's iPad",
    })
  })

  it('falls back to generic git commit metadata without a saved device id', () => {
    expect(workspaceGitCommitIdentityFromSettings({ bluetoothDeviceIdentity: { deviceName: "Alex's MacBook" } })).toEqual({
      name: 'Poutine',
      email: 'poutine@local',
      deviceId: 'user',
      deviceName: '',
    })
  })

  // Shared golden fixtures — the SAME file (shared/commit-message-fixtures.json) is asserted by
  // the Swift test (PoutineGitCore CommitMessageFormatTests), so any drift between the macOS/desktop
  // and iOS commit messages fails CI. <os> <name> <id> <iso>, empty name omitted.
  it.each(commitMessageFixtures)('matches the shared golden fixture for $os/$deviceName/$deviceId', (fixture) => {
    const identity = { deviceId: fixture.deviceId, deviceName: fixture.deviceName }
    expect(poutineGitCommitMessage(fixture.os, identity, new Date(fixture.timestamp))).toBe(fixture.expected)
  })
})
