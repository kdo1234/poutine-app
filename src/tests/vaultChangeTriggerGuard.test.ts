// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readScannedFiles, repoRoot } from './sourceFileScanner'
import { at } from '../test/at'

// STORE-11 (docs/technical-guide.md#architecture-principles): only Poutine writes the vault,
// and what gets indexed and committed comes only from the vault's write queue (its jobs'
// results and change events) and a sync's report of what it changed (`changedPaths`, a
// conflict resolution's object). Nothing watches the vault, so this guard fails when:
// - anything watches the vault's files (chokidar, fs.watch, FSEvents, a file presenter);
// - anything but the queue's change broadcast sends `vault:changed` to a window;
// - anything outside a queue job spawns `git commit` (each commit site is listed with the
//   queue job that reaches it);
// - the desktop window indexes anything (its index is the device index service: a scoped
//   update there only refreshes loaded records and waits for the service);
// - an in-window reindex (iOS until Phase 4) runs from anything but the queue, a sync report
//   or the boot's git catch-up (every scoped-reindex call site and sync-report reader is listed);
// - a public "note this path pending" entry point comes back to either queue;
// - main tells the device index service (READ-6) of changes from anything but the queue's
//   change events and commits, a sync report or the vault-open git catch-up.

const ts = new Set(['.ts', '.tsx', '.mjs'])
const swift = new Set(['.swift'])
const isTest = (path: string) => /\.(?:test|prop\.test|chaos\.test)\.[cm]?[jt]sx?$/u.test(path) || /\/Tests\//u.test(path) || path.includes('/test/') || path.includes('/chaos/')

async function scanned(roots: string[], extensions: ReadonlySet<string>) {
  return (await readScannedFiles(roots, { sourceExtensions: extensions })).filter((file) => !isTest(file.relativePath))
}

function hits(files: Array<{ relativePath: string; text: string }>, pattern: RegExp) {
  return files.flatMap((file) => file.text.split('\n').flatMap((line, index) => (pattern.test(line) ? [`${file.relativePath}:${index + 1}`] : [])))
}

/** The `function name(` body in `text` (up to the next top-level `\n}\n`). */
function functionBody(text: string, name: string) {
  const start = text.search(new RegExp(`\\n(?:export )?(?:async )?function ${name}\\(`, 'u'))
  expect(start, `function ${name}`).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('\n}\n', start) + 3)
}

/** The top-level function each matching line of `text` sits in. */
function enclosingFunctions(text: string, pattern: RegExp) {
  const names: string[] = []
  let current = '<top level>'
  for (const line of text.split('\n')) {
    const declared = /^(?:export )?(?:async )?function (\w+)\(/u.exec(line) ?? /^(?:export )?const (\w+) = /u.exec(line)
    if (declared) current = at(declared, 1)
    if (pattern.test(line)) names.push(current)
  }
  return names
}

/** The class method (two-space indented `name(` or `async name(`) each matching line of `text` sits in. */
function enclosingMethods(text: string, pattern: RegExp) {
  const names: string[] = []
  let current = '<none>'
  for (const line of text.split('\n')) {
    const declared = /^ {2}(?:private |static )*(?:async )?(\w+)\(/u.exec(line)
    if (declared) current = at(declared, 1)
    if (pattern.test(line)) names.push(current)
  }
  return names
}

describe('the write queue and sync reports are the only index and commit triggers (STORE-11)', () => {
  it('watches no vault files on either platform', async () => {
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    expect(Object.keys({ ...packageJson.dependencies, ...packageJson.devDependencies })).not.toContain('chokidar')
    const electron = await scanned(['electron'], ts)
    expect(hits(electron, /from 'chokidar'|\bfs\.watch\(|\bwatchFile\(|\bwatch\(\s*join\(|from 'node:fs'.*\bwatch\b/u)).toEqual([])
    const native = await scanned(['ios/PoutineMobileCore/Sources', 'ios/PoutinePlugins/Sources', 'swift/PoutineSyncCore/Sources', 'swift/PoutineGitCore/Sources', 'mac/BluetoothSyncHelper/Sources'], swift)
    expect(hits(native, /\bFSEventStream|makeFileSystemObjectSource|NSFilePresenter|NSMetadataQuery\b/u)).toEqual([])
  })

  it('sends vault:changed to windows only from the queue\'s change broadcast', async () => {
    const electron = await scanned(['electron'], ts)
    const senders = hits(electron, /['"]vault:changed['"]/u).filter((hit) => !hit.startsWith('electron/preload.ts:'))
    const main = readFileSync(join(repoRoot, 'electron/main.ts'), 'utf8')
    expect(enclosingFunctions(main, /['"]vault:changed['"]/u)).toEqual(['broadcastVaultChange'])
    expect(senders.every((hit) => hit.startsWith('electron/main.ts:')), senders.join('\n')).toBe(true)
    // …which only the queue's emitChange effect calls.
    expect(enclosingFunctions(main, /\bbroadcastVaultChange\(root, /u)).toEqual(['mainVaultQueueEffects'])
    // The preload only listens.
    const preload = readFileSync(join(repoRoot, 'electron/preload.ts'), 'utf8')
    expect(preload).not.toMatch(/ipcRenderer\.(?:send|invoke)\(['"]vault:changed/u)
  })

  it('has no public "note this path pending" entry point: a run job reports what it wrote itself', async () => {
    const all = [...await scanned(['electron', 'src'], ts), ...await scanned(['ios/PoutineMobileCore/Sources', 'ios/PoutinePlugins/Sources'], swift)]
    expect(hits(all, /\bnotePending\b/u)).toEqual([])
  })

  // Every git commit in Electron main, and the queue job that reaches it. A new commit site
  // fails here until it runs inside a queue job and is listed with that job.
  const commitSites: Record<string, string[]> = {
    // The queue's commit jobs (auto, commit, snapshot, drain) through commitQueuedVaultWork,
    // and the first-commit .gitignore of a repo the vault-open job creates.
    'electron/main.ts': ['commitWorkspaceGitIgnoreLocked', 'commitWorkspaceFiles', 'commitWorkspaceSnapshot'],
    // An agent run's commit and revert: the queue's `agent-run` run job (agentRunServices).
    'electron/agentRunGit.ts': ['commitAgentRunPaths', 'revertAgentRunCommit'],
    // A backup restore: the queue's exclusive `restore` job.
    'electron/gitRepoBackupStore.ts': ['<restore>'],
  }

  it('spawns git commit only inside queue jobs (listed commit sites)', async () => {
    const electron = await scanned(['electron'], ts)
    const commitPattern = /['"]commit['"],\s*['"]-/u
    const files = [...new Set(hits(electron, commitPattern).map((hit) => hit.split(':')[0]))].sort()
    expect(files).toEqual(Object.keys(commitSites).sort())
    for (const [file, functions] of Object.entries(commitSites)) {
      if (functions[0] === '<restore>') continue
      const text = readFileSync(join(repoRoot, file), 'utf8')
      expect([...new Set(enclosingFunctions(text, commitPattern))].sort(), file).toEqual([...functions].sort())
    }
    // Main's own commit functions run only as the queue's commit jobs.
    const main = readFileSync(join(repoRoot, 'electron/main.ts'), 'utf8')
    expect(enclosingFunctions(main, /\bcommitWorkspace(?:Files|Snapshot)\(root[,)]/u)).toEqual(['commitQueuedVaultWork', 'commitQueuedVaultWork'])
    expect(enclosingFunctions(main, /\bcommitQueuedVaultWork\(root, /u)).toEqual(['mainVaultQueueEffects'])
    expect(functionBody(main, 'mainVaultQueueEffects')).toMatch(/commit: \(request\) =>/u)
  })

  // STORE-9: every raw node:fs write, delete, move or copy in Electron main, per enclosing
  // function with its count. Those calls live only in electron/atomicWrite.ts (STORE-4). Every
  // other Electron file calls that owner, including a queue job's vault write. A new site, or one
  // more call in a listed function, fails until it is reviewed and listed.
  const fsWriteSites: Record<string, { sites: Record<string, number>; why: string }> = {
    'electron/atomicWrite.ts': { sites: { copyFilteredTree: 1, copyPathSync: 1, createExclusiveSync: 1, directoryKeepsFileModes: 1, movePathNoReplaceSync: 2, openAtomicWriteHandle: 3, openExclusiveOwnerWriteStream: 1, publishByExclusiveClaim: 1, publishExistingSync: 1, publishTemp: 3, removeFolderOfEmptyFolders: 1, removePathIfPresent: 1, removePathSync: 1, removeTree: 1, removeTreeSync: 1, renameCheckedSync: 1, renamePathSync: 1, writeFileAtomicOnce: 1, writeFileAtomicSyncOnce: 1 }, why: 'the filesystem owner: temp publish, exclusive create (an O_EXCL claim where the volume has no hard links, WN4), an exclusive owner-only stream (the backup archive), a streamed atomic write handle (temp file, rename on commit), append, no-replace move, delete (an emptied folder too, and async delete where a missing name is success), a file copy, the file-mode probe (WN5), and a filtered copy into a new directory. A checked rename and each atomic publish attempt clean up their own temp file. Every other Electron write calls this' },
  }

  it('writes or deletes vault files only inside queue jobs (every fs write site is listed, STORE-9)', async () => {
    const electron = (await scanned(['electron'], ts)).filter((file) => !file.relativePath.startsWith('electron/testFixtures/'))
    const write = /(?:\b(?:fs|fsp|fsPromises)\.|(?<![.\w$]))(?:writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|rmdir|rmdirSync|truncate|truncateSync|symlink|symlinkSync|createWriteStream)\(/u
    const found: Record<string, Record<string, number>> = {}
    for (const file of electron) {
      let current = '<top level>'
      for (const line of file.text.split('\n')) {
        const declared = /^(?:export )?(?:async )?function\*? ?(\w+)\(/u.exec(line) ?? /^(?:export )?const (\w+) = /u.exec(line) ?? /^ {2}(?:private |static |public |protected )*(?:async )?(\w+)\(.*\{\s*$/u.exec(line)
        if (declared) current = at(declared, 1)
        const trimmed = line.trim()
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue
        if (!write.test(line)) continue
        const sites = (found[file.relativePath] ??= {})
        sites[current] = (sites[current] ?? 0) + 1
      }
    }
    const expected = Object.fromEntries(Object.entries(fsWriteSites).map(([file, entry]) => [file, entry.sites]))
    expect(found).toEqual(expected)
  })

  it('tells the device index service what changed only from the queue, its commits, a sync report and the vault-open catch-up', async () => {
    const main = readFileSync(join(repoRoot, 'electron/main.ts'), 'utf8')
    expect(enclosingFunctions(main, /\bindexServiceHost\.(?:queueChanged|queueCommitted|syncChanged|vaultOpened)\(/u)).toEqual([
      'openVaultInIndexService', // (c) a window mounted the vault: open + catch-up (a queue job)
      'reportQueueCommitToIndexService', // (a) a queue commit
      'forwardSyncReportToIndexService', // (b) a sync's changedPaths / conflict resolution
      'mainVaultQueueEffects', // (a) the queue's change events
    ])
    expect(functionBody(main, 'forwardSyncReportToIndexService')).toMatch(/syncReportedVaultChanges\(root, event\)/u)
    // A sync that couldn't say what it changed reads the whole vault again, never nothing.
    expect(functionBody(main, 'forwardSyncReportToIndexService')).toMatch(/if \(changes === null\) \{.*?indexServiceHost\.rebuild\(root\).*?return\n {2}\}/su)
    // The catch-up is the git diff, run as a job of the vault's queue.
    expect(main).toMatch(/queue\.run\('index-service-catch-up', \(\) => vaultChangesSince\(runGit, root, since,/u)
    // So is a queue commit's diff from the recorded commit (STORE-11: a snapshot takes outside edits).
    expect(main).toMatch(/queue\.run\('index-service-commit-diff', async \(\) => \(\{ changes: await vaultCommitChanges\(runGit, root, from, head\), pending: queue\.pendingPaths\(\) \}\)\)/u)
    // The index writer (shared by both owners) lists a vault's files only to rebuild it (no
    // recorded commit), never to find changes.
    const service = await scanned(['electron/indexService', 'src/services/deviceIndex'], ts)
    expect(hits(service, /(?<!function )\bloadVaultIndexData\(/u).map((hit) => hit.split(':')[0])).toEqual(['src/services/deviceIndex/indexWriter.ts'])
    expect(enclosingMethods(readFileSync(join(repoRoot, 'src/services/deviceIndex/indexWriter.ts'), 'utf8'), /\bloadVaultIndexData\(/u)).toEqual(['rebuild'])
  })

  it('submits the vault-open snapshot before the index service opens the vault (outside edits enter there, then the catch-up indexes them)', () => {
    // The one point where changes made outside Poutine enter: the vault-open snapshot commits
    // every dirty file as a queue job, and the service's catch-up (a later job of the same
    // FIFO queue) indexes the diff from its recorded commit, which holds that commit
    // (electron/vaultOpenSnapshot.test.ts runs the sequence on a real repo).
    const vault = readFileSync(join(repoRoot, 'electron/vaultIpc.ts'), 'utf8')
    const start = vault.indexOf("ipc.handle('vault:watch'")
    expect(start).toBeGreaterThan(-1)
    const handler = vault.slice(start, vault.indexOf('\n  })\n', start))
    const snapshot = handler.indexOf('void queue.snapshot()')
    const open = handler.indexOf('openVaultInIndexService(trustedRoot)')
    expect(snapshot, 'the vault-open snapshot is submitted in vault:watch').toBeGreaterThan(-1)
    expect(open, 'vault:watch opens the vault in the index service after submitting the snapshot').toBeGreaterThan(snapshot)
  })

  it('indexes nothing in a window (desktop or iOS): the device index owner indexes what is reported', () => {
    const scoped = readFileSync(join(repoRoot, 'src/services/scopedVaultReindex.ts'), 'utf8')
    // A scoped refresh reads the changed files into the window's records and waits for the owner.
    expect(scoped).not.toMatch(/indexWorkspaceDelta|updateWorkspaceIndexDelta|writeVaultIndex|createSqliteIndex|openPoutineIndex/u)
    expect(functionBody(scoped, 'applyScopedLoadedChanges')).toMatch(/awaitDeviceIndexWrites\(deps\.root\)/u)
    // Neither platform's bridge has an in-window index call.
    const preload = readFileSync(join(repoRoot, 'electron/preload.ts'), 'utf8')
    for (const channel of ['vault:rebuildIndex', 'vault:writeIndex', 'vault:readIndex', 'vault:logUsage', 'vault:indexChanged', 'vault:changesSince']) expect(preload).not.toContain(channel)
    const capacitor = readFileSync(join(repoRoot, 'src/platform/capacitorPlatformApi.ts'), 'utf8')
    expect(capacitor).not.toMatch(/readVaultIndex|writeVaultIndex|vaultChangesSince|PendingVaultChanges/u)
    // iOS: the owner's catch-up is the libgit2 diff, run as a job of the vault's write queue.
    const owner = readFileSync(join(repoRoot, 'ios/PoutineMobileCore/Sources/PoutineMobileCore/DeviceIndexOwner.swift'), 'utf8')
    expect(owner).toMatch(/VaultWriteQueue\.forVault\(repoPath\)\.perform\(\.batch, source: \.localNative\) \{ _ in\n\s+try await VaultGitCatchUp\.changes\(/u)
    // …and a save commit's diff from the recorded commit (it stages the whole dirty tree).
    expect(owner).toMatch(/VaultWriteQueue\.forVault\(repoPath\)\.perform\(\.batch, source: \.localNative\) \{ _ in\n\s+await VaultGitCatchUp\.commitChanges\(/u)
  })

  // Every scoped refresh of a window's records (the device index owner indexes the same paths
  // from the queue or the sync, READ-6), and what feeds it.
  const reindexSites: Record<string, string> = {
    'src/app/useVaultBoot.ts': 'queue change events (onVaultChanged) and sync reports (syncReportedVaultChanges)',
    'src/app/mountedVaultRuntimeBoot.ts': 'the same two, for a mounted vault',
    'src/app/appVaultWriteCoordinator.ts': 'the window\'s own queue write (its read-model mutation)',
    'src/app/deleteOperationRunnerDeps.ts': 'the paths a delete operation or its undo moved, after its queue batch landed',
  }

  it('reindexes only from the queue, a sync report or the git catch-up', async () => {
    const src = await scanned(['src'], ts)
    const callers = [...new Set(hits(src, /(?<!function )\bapplyScopedVaultReindex\(/u).map((hit) => hit.split(':')[0]))].sort()
    expect(callers).toEqual(Object.keys(reindexSites).sort())
    // A sync's report is read in one place; the platform bridge only decodes it.
    const reportReaders = [...new Set(hits(src, /\.changedPaths\b/u).map((hit) => hit.split(':')[0]))].sort()
    expect(reportReaders).toEqual(['src/app/syncReportedVaultChanges.ts', 'src/platform/capacitorPlatformApi.ts'])
    // No window catches up: the owners do, never from a listing of the vault's files.
    expect(hits(src, /\blistVaultFileStats\b/u)).toEqual([])
    expect(hits(src, /\.vaultChangesSince\?*\.?\(/u)).toEqual([])
  })
})
