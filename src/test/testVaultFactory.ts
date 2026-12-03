import { recordWithDefaults } from '../domain/newRecord'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, vi, type Mock } from 'vitest'
import { vaultPathForObject } from '../domain/objectSchemas'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { inboxProjectId, inboxProjectRecord } from '../domain/inboxProject'
import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { parseVaultChat, parseVaultMessages, serializeVaultChat, type VaultChatMetadata } from '../services/chatVault'
import type { PoutineIndex } from '../services/sqliteIndex'
import { createWorkspaceIndex } from './nodeSqliteIndex'
import { closeTestDeviceIndex, idleTestDeviceIndex, testDeviceIndex } from './deviceIndexTestService'
import { loadFullVaultForReindex } from '../services/vault'
import { hardenedGitEnv } from '../../electron/gitCommand'
import { gitBin } from '../../scripts/lib/gitBin.mjs'
import { runGit, runGitBytes } from '../../electron/commandRunner'
import type { IndexServiceHost } from '../../electron/indexServiceHost'
import { knownVaultRootForMount, readVaultSettingsYamlSync } from '../../electron/knownVaultTrust'
import { ReadOnlyImportRoots } from '../../electron/readOnlyImportRoots'
import { createTrustedIpcMain, type RawIpcMain } from '../../electron/trustedIpc'
import { assertMountedVaultRoot, vaultFileTargetForWindow } from '../../electron/vaultFileTarget'
import { registerVaultIpc, type VaultIpcDeps } from '../../electron/vaultIpc'
import { VaultMountRegistry } from '../../electron/vaultMountRegistry'
import { applyVaultQueueOp, readVaultFileText, readVaultQueueFileBytes } from '../../electron/vaultQueueApply'
import { resolveTrustedFilePathReal, resolveTrustedVaultRootReal } from '../../electron/vaultPathTrust'
import { relativeVaultMutationPath } from '../../electron/vaultRelativePath'
import { VaultRootTrust } from '../../electron/vaultRootTrust'
import { createVaultWriteQueue, createVaultWriteQueueRegistry } from '../../electron/vaultWriteQueue'
import { WindowVaultAccess } from '../../electron/windowVaultAccess'
import { listJsonFiles, walkSessionFiles } from '../../electron/vaultFileLists'
import { dirtyCommittablePathsFromStatusZ, gitHistoryRelativePath, parseVaultGitHistory, readObjectGitVersion } from '../../electron/workspaceGit'
import { compareCodePoints } from '../domain/compareCodePoints'
import { decodeIpcError } from '../platform/ipcErrorTransport'
import type { PlatformApi } from '../platform/platformApiTypes'
import { vaultIpcChannels } from '../platform/vaultIpcChannels'
import { errnoCode } from '../domain/errors'
import { slashPath } from '../domain/vaultPathIdentity'

/** Every kind's directory, then the vault's fixed folders. */
export const testVaultDirectories: ReadonlyArray<ObjectKind | 'chat' | 'assets' | 'settings' | '.poutine'> = [
  ...objectKinds,
  'chat',
  'assets',
  'settings',
  '.poutine',
]

export type TestVaultChat = Parameters<typeof serializeVaultChat>[0]

interface TestVaultSeed {
  objects?: Array<{ kind: ObjectKind; object: WorkspaceObject }>
  chats?: TestVaultChat[]
  settings?: Record<string, string>
  assets?: Record<string, string | Uint8Array>
  files?: Record<string, string | Uint8Array>
}

export interface TestVaultOptions extends TestVaultSeed {
  git?: boolean
  cleanup?: boolean
  rootAlias?: string
}

export interface TestVaultApi extends PlatformApi {
  __vault: TestVault
  listFiles: Mock<PlatformApi['listFiles']>
  listMarkdown: Mock<PlatformApi['listMarkdown']>
  listChatFiles: Mock<PlatformApi['listChatFiles']>
  listEvalFiles: Mock<NonNullable<PlatformApi['listEvalFiles']>>
  readFile: Mock<PlatformApi['readFile']>
  writeFile: Mock<PlatformApi['writeFile']>
  writeFileIfUnchanged: Mock<NonNullable<PlatformApi['writeFileIfUnchanged']>>
  readAppSettings: Mock<PlatformApi['readAppSettings']>
  appendFile: Mock<NonNullable<PlatformApi['appendFile']>>
  writeBinaryFile: Mock<PlatformApi['writeBinaryFile']>
  deleteFile: Mock<PlatformApi['deleteFile']>
  moveFile: Mock<NonNullable<PlatformApi['moveFile']>>
}

export interface TestVault {
  root: string
  paths: Record<(typeof testVaultDirectories)[number], string>
  cleanup: () => void
  writeObject: (kind: ObjectKind, object: WorkspaceObject) => string
  readObjectFile: (kind: ObjectKind, id: string) => string
  writeChat: (chat: TestVaultChat, fileStem?: string) => string
  writeSettings: (name: string, content: string) => string
  writeAsset: (relativePath: string, content: string | Uint8Array) => string
  writeFile: (relativePath: string, content: string | Uint8Array) => string
  writeCorruptFile: (relativePath: string, content?: string) => string
  readFile: (relativePathOrAbsolutePath: string) => string
  readBinaryFile: (relativePathOrAbsolutePath: string) => Uint8Array
  deleteFile: (relativePathOrAbsolutePath: string) => void
  listFiles: () => Array<{ path: string; updatedAt: string }>
  listMarkdown: () => Array<{ path: string; updatedAt: string }>
  listChatFiles: () => Array<{ path: string; updatedAt: string }>
  listEvalFiles: () => Array<{ path: string; updatedAt: string }>
  installElectronApi: () => TestVaultApi
  toRealPath: (path: string) => string
  toDisplayPath: (path: string) => string
  /**
   * A test index of the vault's files (in-memory node:sqlite); `writeIndex` (default: always):
   * also has the test's device index build the vault now (an index that exists before boot).
   */
  rebuildIndex: (options?: { writeIndex?: () => boolean }) => Promise<{ index: PoutineIndex; errors: Array<{ path: string; message: string }> }>
  initGit: () => void
  git: (args: string[]) => string
  gitStatus: () => string
  gitLog: () => string
  commitAll: (message?: string) => string
}

const activeVaults = new Set<TestVault>()

afterEach(async () => {
  await idleTestDeviceIndex()
  await closeTestDeviceIndex()
  for (const vault of activeVaults) vault.cleanup()
  activeVaults.clear()
})

function assertInsideVault(root: string, path: string) {
  const absolute = isAbsolute(path) ? path : join(root, path)
  const resolvedRoot = resolve(root)
  const resolvedPath = resolve(absolute)
  if (resolvedPath !== resolvedRoot && !resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error(`Path is outside test vault: ${path}`)
  }
  return resolvedPath
}

function ensureParent(path: string) {
  mkdirSync(resolve(path, '..'), { recursive: true })
}

function updatedAt(path: string) {
  return statSync(path).mtime.toISOString()
}

function walkFiles(root: string) {
  const files: string[] = []
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      if (name === '.git') continue
      const path = join(directory, name)
      const stat = statSync(path)
      if (stat.isDirectory()) visit(path)
      else files.push(path)
    }
  }
  visit(root)
  return files
}

function defaultChat(createdAt = '2026-05-11T12:00:00.000Z'): TestVaultChat {
  return {
    format: 'poutine.chat.v1',
    id: 'chat_260509_120000_0a0a',
    title: 'Seeded chat',
    startedOnDeviceId: 'device_test',
    startedOnDeviceName: 'Test Mac',
    createdAt: createdAt,
    updatedAt: createdAt,
    currentMessageId: 'msg_00000001',
    messages: [
      {
        id: 'msg_00000001',
        role: 'user',
        content: [{ type: 'text', text: 'Seeded chat message' }],
        createdAt: createdAt,
        parent_message_id: null,
        status: { type: 'complete', reason: 'stop' },
      },
    ],
  }
}

export function seededPerson(overrides: Partial<Extract<WorkspaceObject, { firstName: string }>> = {}) {
  return {
    id: 'person_00000001',
    firstName: 'Susie',
    lastName: 'Example',
    favorite: false,
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  } satisfies Extract<WorkspaceObject, { firstName: string }>
}

export function seededProject(overrides: Partial<Extract<WorkspaceObject, { name: string; members: string[]; description: string }>> = {}) {
  return recordWithDefaults('project', {
    id: 'project_00000001',
    name: 'Project 1',
    description: 'Seeded project',
    favorite: false,
    ownerId: 'person_00000001',
    members: ['person_00000001'],
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  }) satisfies Extract<WorkspaceObject, { name: string; members: string[]; description: string }>
}

export function seededTask(overrides: Partial<Extract<WorkspaceObject, { name: string; assignees: string[] }>> = {}) {
  return recordWithDefaults('task', {
    id: 'task_00000001',
    name: 'Review security compliance features',
    status: 'open',
    assignees: ['person_00000001'],
    dueDate: '2026-05-19',
    urgent: false,
    projectId: 'project_00000001',
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  }) satisfies Extract<WorkspaceObject, { name: string; assignees: string[] }>
}

export function seededNote(overrides: Partial<Extract<WorkspaceObject, { body: string; people: string[] }>> = {}) {
  return recordWithDefaults('note', {
    id: 'note_00000001',
    body: 'A seeded note linked to Project 1.',
    people: ['person_00000001'],
    projectId: 'project_00000001',
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  }) satisfies Extract<WorkspaceObject, { body: string; people: string[] }>
}

function seededTranscript(overrides: Partial<Extract<WorkspaceObject, { transcript: string; taskSuggestions: unknown[] }>> = {}) {
  return {
    id: 'transcript_00000001',
    name: 'Seeded transcript',
    date: '2026-05-11',
    participants: ['person_00000001'],
    transcript: 'Seeded transcript text.',
    taskSuggestions: [],
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  } satisfies Extract<WorkspaceObject, { transcript: string; taskSuggestions: unknown[] }>
}

function seededPage(overrides: Partial<Extract<WorkspaceObject, { rows: unknown[]; name: string }>> = {}) {
  return recordWithDefaults('paper', {
    id: 'paper_00000001',
    date: '2026-05-11',
    name: 'Seeded page',
    participants: ['person_00000001'],
    rows: [],
    createdAt: '2026-05-11T10:00:00.000Z',
    updatedAt: '2026-05-11T10:00:00.000Z',
    ...overrides,
  }) satisfies Extract<WorkspaceObject, { rows: unknown[]; name: string }>
}

export type SeedObjectRecordsOptions = {
  person?: Partial<ReturnType<typeof seededPerson>> | false
  project?: Partial<ReturnType<typeof seededProject>> | false
  task?: Partial<ReturnType<typeof seededTask>> | false
  note?: Partial<ReturnType<typeof seededNote>> | false
  transcript?: Partial<ReturnType<typeof seededTranscript>> | false
  page?: Partial<ReturnType<typeof seededPage>> | false
  extra?: Array<{ kind: ObjectKind; object: WorkspaceObject }>
}

export function seedObjectRecords(options: SeedObjectRecordsOptions = {}) {
  const records: Array<{ kind: ObjectKind; object: WorkspaceObject }> = []
  if (options.person !== false) records.push({ kind: 'person', object: seededPerson(options.person) })
  if (options.project !== false) records.push({ kind: 'project', object: seededProject(options.project) })
  if (options.task !== false) records.push({ kind: 'task', object: seededTask(options.task) })
  if (options.note !== false) records.push({ kind: 'note', object: seededNote(options.note) })
  if (options.transcript !== false) records.push({ kind: 'transcript', object: seededTranscript(options.transcript) })
  if (options.page !== false) records.push({ kind: 'paper', object: seededPage(options.page) })
  records.push(...options.extra ?? [])
  return records
}

// Deps the test vault never calls throw if a handler reaches them. Listings and vault git history are the shared helpers.
function unusedIpcDep<T>(name: string): T {
  return (() => {
    throw new Error(`Test vault IPC does not provide ${name}.`)
  }) as T
}

function unusedIpcObject<T extends object>(name: string): T {
  return new Proxy({}, {
    get(_target, property) {
      if (property === 'then') return undefined
      return unusedIpcDep(`${name}.${String(property)}`)
    },
  }) as T
}

function isGitRevision(value: string) {
  return /^[a-f0-9]{7,40}$/i.test(value)
}

async function readTestGitObjectVersion(root: string, path: string, revision: string) {
  const relativePath = gitHistoryRelativePath(root, path)
  if (!relativePath) return { ok: false as const, reason: 'outside-vault' as const }
  if (!isGitRevision(revision)) return { ok: false as const, reason: 'invalid-revision' as const }
  if (!existsSync(join(root, '.git'))) return { ok: false as const, reason: 'no-repository' as const }
  return readObjectGitVersion({ text: runGit, bytes: runGitBytes }, root, relativePath, revision)
}

async function testGitDirtyWorkspacePaths(root: string) {
  if (!existsSync(join(root, '.git'))) return { ok: false as const, reason: 'no-repository' as const }
  const status = await runGit(root, ['status', '--porcelain', '-z', '--untracked-files=all'])
  if (status.code !== 0) return { ok: false as const, reason: 'status-failed' as const }
  return { ok: true as const, dirtyPaths: dirtyCommittablePathsFromStatusZ(status.stdout) }
}

const testVaultSenderId = 1

function memoryIpcMain() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipc = {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener) },
    handleOnce: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener) },
    on: () => ipc,
    once: () => ipc,
    removeListener: () => ipc,
    removeHandler: (channel: string) => { handlers.delete(channel) },
  }
  return { ipc: ipc as unknown as RawIpcMain, handlers }
}

/** Real vault handlers for this temp vault. Writes, trust and git history have no local fallback. */
function wireTestVaultIpc(input: {
  root: string
  readAppSettings: () => Promise<Record<string, unknown>>
  onQueueChange: (relativePath: string, event: 'change' | 'unlink', source: VaultChangeEvent['source']) => void
  wrapCleanup: (remove: () => void) => void
}) {
  const trustFile = join(tmpdir(), `poutine-test-vault-trust-${basename(input.root)}.json`)
  input.wrapCleanup(() => { rmSync(trustFile, { force: true }) })
  const trust = new VaultRootTrust({ filePath: trustFile })
  trust.grant(input.root)
  const access = new WindowVaultAccess()
  access.mount(input.root, testVaultSenderId)
  const importReadRoots = new ReadOnlyImportRoots()
  const standaloneFiles = new Set<string>()

  async function assertTrustedVaultRoot(rootInput: unknown) {
    const requested = typeof rootInput === 'string' ? rootInput : ''
    if (requested.trim() && !trust.has(requested)) {
      const known = knownVaultRootForMount(await input.readAppSettings(), requested, readVaultSettingsYamlSync)
      if (known.ok) trust.grantForSession(known.root)
    }
    return resolveTrustedVaultRootReal(rootInput, trust.roots())
  }

  async function senderVaultFile(senderId: number, path: unknown) {
    const trustedPath = await resolveTrustedFilePathReal(path, trust.roots(), standaloneFiles)
    const target = vaultFileTargetForWindow(trustedPath, {
      vaultRoots: trust.roots(),
      standaloneFolders: [],
      standaloneFiles,
    }, (vaultRoot) => access.subscriberIds(vaultRoot).includes(senderId))
    return { trustedPath, root: target.root }
  }

  const queues = createVaultWriteQueueRegistry((queueRoot) => createVaultWriteQueue({
    readText: (path) => readVaultFileText(queueRoot, path),
    readBytes: (path) => readVaultQueueFileBytes(queueRoot, path),
    apply: (op) => applyVaultQueueOp(queueRoot, op).then(() => undefined),
    commit: () => Promise.resolve({ committed: false }),
    onCommitHealth: () => undefined,
    emitChange: (change) => {
      if (resolve(queueRoot) !== resolve(input.root)) return
      input.onQueueChange(change.path, change.event, change.source ?? 'local-ui')
    },
  }, { autoCommit: false }))

  const deps: VaultIpcDeps = {
    agentRunServices: { recoverAbandonedRuns: unusedIpcDep('agentRunServices.recoverAbandonedRuns') },
    assertSenderReadableFilePath: async (senderId, path) => (await importReadRoots.grantedReadPath(path)) ?? (await senderVaultFile(senderId, path)).trustedPath,
    assertSenderVaultRoot: (senderId, rootInput) => assertMountedVaultRoot(rootInput, assertTrustedVaultRoot, (trustedRoot) => access.subscriberIds(trustedRoot).includes(senderId)),
    assertTrustedVaultRoot,
    claimVaultInstanceLock: unusedIpcDep('claimVaultInstanceLock'),
    confirmCloudVaultFolder: unusedIpcDep('confirmCloudVaultFolder'),
    ensureWorkspaceGitRepo: unusedIpcDep('ensureWorkspaceGitRepo'),
    evalOpenDialogCopy: unusedIpcDep('evalOpenDialogCopy'),
    flushWorkspaceGitCommit: unusedIpcDep('flushWorkspaceGitCommit'),
    forgetVaultsTheDeviceNoLongerKnows: unusedIpcDep('forgetVaultsTheDeviceNoLongerKnows'),
    gitDirtyWorkspacePaths: testGitDirtyWorkspacePaths,
    gitRepoBackupStore: { recoverInterruptedRestore: unusedIpcDep('gitRepoBackupStore.recoverInterruptedRestore') },
    grantVaultRoot: (granted) => { trust.grant(granted) },
    importReadRoots,
    indexServiceHost: unusedIpcObject<IndexServiceHost>('indexServiceHost'),
    listJsonFiles,
    markOpenedVaultShared: unusedIpcDep('markOpenedVaultShared'),
    openVaultInIndexService: unusedIpcDep('openVaultInIndexService'),
    parseVaultGitHistory,
    pruneVaultDayLogsDaily: unusedIpcDep('pruneVaultDayLogsDaily'),
    queueDerivedStateOperation: unusedIpcDep('queueDerivedStateOperation'),
    queueTrustedVaultTextWrite: async (senderId, path, content, condition, attribution) => {
      if (typeof content !== 'string') throw new Error('A vault text write needs text content.')
      const file = await senderVaultFile(senderId, path)
      return queues.for(file.root).write({ path: relativeVaultMutationPath(file.root, file.trustedPath), content, ...condition, ...attribution }, senderId)
    },
    readAppSettings: () => input.readAppSettings(),
    readGitObjectVersion: readTestGitObjectVersion,
    releaseVaultInstanceLock: unusedIpcDep('releaseVaultInstanceLock'),
    requestLanSyncResponse: unusedIpcDep('requestLanSyncResponse'),
    revokeIndexServiceVault: unusedIpcDep('revokeIndexServiceVault'),
    senderVaultFile,
    showOpenDialogWithParent: unusedIpcDep('showOpenDialogWithParent'),
    vaultCreator: {
      defaultNewVaultLocation: unusedIpcDep('vaultCreator.defaultNewVaultLocation'),
      createVault: unusedIpcDep('vaultCreator.createVault'),
    },
    vaultEvalArtifactDirectory: unusedIpcDep('vaultEvalArtifactDirectory'),
    vaultMounts: new VaultMountRegistry(),
    vaultOpenBarrier: { begin: () => () => undefined },
    vaultQueuePath: relativeVaultMutationPath,
    vaultRegistryPathsFromSettings: unusedIpcDep('vaultRegistryPathsFromSettings'),
    vaultRootTrust: () => trust,
    vaultWriteQueueFor: (queueRoot) => queues.for(queueRoot),
    vaultWriteQueues: queues,
    walkSessionFiles,
    windowVaultAccess: access,
  }

  const { ipc, handlers } = memoryIpcMain()
  const trusted = createTrustedIpcMain(ipc, () => true, () => undefined, vaultIpcChannels)
  registerVaultIpc(trusted, deps)
  const event = { sender: { id: testVaultSenderId, isDestroyed: () => false, send() { return undefined } } }
  return {
    async invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
      const handler = handlers.get(channel)
      if (!handler) throw new Error(`Test vault IPC has no handler for ${channel}.`)
      try {
        return await handler(event, ...args) as T
      } catch (error) {
        throw decodeIpcError(error)
      }
    },
  }
}

export function createTestVault(options: TestVaultOptions = {}): TestVault {
  const root = mkdtempSync(join(tmpdir(), 'poutine-test-vault-'))
  const rootAlias = options.rootAlias?.replace(/\/+$/u, '')
  const cleanupEnabled = options.cleanup !== false
  const paths = Object.fromEntries(testVaultDirectories.map((directory) => {
    const path = join(root, directory)
    mkdirSync(path, { recursive: true })
    return [directory, path]
  })) as TestVault['paths']

  const vault: TestVault = {
    root,
    paths,
    cleanup() {
      if (existsSync(root)) rmSync(root, { recursive: true, force: true })
      activeVaults.delete(vault)
    },
    writeObject(kind, object) {
      return vault.writeFile(vaultPathForObject(kind, object.id), serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null }))
    },
    readObjectFile(kind, id) {
      return vault.readFile(vaultPathForObject(kind, id))
    },
    writeChat(chat, fileStem) {
      const stem = fileStem ?? chat.id
      return vault.writeFile(`chat/${stem}.json`, serializeVaultChat({ startedOnDeviceId: 'device_test', startedOnDeviceName: 'Test Mac', ...chat }))
    },
    writeSettings(name, content) {
      return vault.writeFile(`settings/${name}`, content)
    },
    writeAsset(relativePath, content) {
      return vault.writeFile(`assets/${relativePath}`, content)
    },
    writeFile(relativePath, content) {
      const path = assertInsideVault(root, vault.toRealPath(relativePath))
      ensureParent(path)
      writeFileSync(path, content)
      return path
    },
    writeCorruptFile(relativePath, content = 'format = "poutine.task.v1"\nid = [not valid toml') {
      return vault.writeFile(relativePath, content)
    },
    readFile(relativePathOrAbsolutePath) {
      return readFileSync(assertInsideVault(root, vault.toRealPath(relativePathOrAbsolutePath)), 'utf8')
    },
    readBinaryFile(relativePathOrAbsolutePath) {
      return readFileSync(assertInsideVault(root, vault.toRealPath(relativePathOrAbsolutePath)))
    },
    deleteFile(relativePathOrAbsolutePath) {
      rmSync(assertInsideVault(root, vault.toRealPath(relativePathOrAbsolutePath)), { recursive: true, force: true })
    },
    listMarkdown() {
      return walkFiles(root)
        .filter((path) => /\.(?:md|toml|yaml|yml)$/u.test(path))
        .map((path) => ({ path: vault.toDisplayPath(path), updatedAt: updatedAt(path) }))
        .sort((left, right) => compareCodePoints(left.path, right.path))
    },
    listFiles() {
      return walkFiles(root)
        .map((path) => ({ path: vault.toDisplayPath(path), updatedAt: updatedAt(path) }))
        .sort((left, right) => compareCodePoints(left.path, right.path))
    },
    listChatFiles() {
      return walkFiles(join(root, 'chat'))
        .filter((path) => /\.json$/u.test(path))
        .map((path) => ({ path: vault.toDisplayPath(path), updatedAt: updatedAt(path) }))
        .sort((left, right) => compareCodePoints(left.path, right.path))
    },
    listEvalFiles() {
      return walkFiles(root)
        .filter((path) => /\.(?:json|toml)$/u.test(path) && /\/(?:evals|pairs|eval-configs|model-comparisons|settings)\//u.test(path))
        .map((path) => ({ path: vault.toDisplayPath(path), updatedAt: updatedAt(path) }))
        .sort((left, right) => compareCodePoints(left.path, right.path))
    },
    installElectronApi() {
      const apiRoot = rootAlias ?? root
      const vaultChangedCallbacks = new Set<(root: string, change?: VaultChangeEvent | VaultChangeEvent[]) => void>()
      // The test's device index indexes this vault from its files (the desktop's own service, in-process).
      const deviceIndex = testDeviceIndex()
      deviceIndex.register({ displayRoot: apiRoot, realRoot: root })
      const queueChanged = (realPath: string, event: 'change' | 'unlink') => deviceIndex.queueChanged(root, relative(root, realPath), event)
      // Writes, listing trust and git history go through registerVaultIpc. No local fallback.
      let readSettings = async (): Promise<Record<string, unknown>> => ({ vaultPath: apiRoot })
      const ipc = wireTestVaultIpc({
        root,
        readAppSettings: () => readSettings(),
        onQueueChange: (relativePath, event, source) => {
          const realPath = join(root, relativePath)
          queueChanged(realPath, event)
          const change: VaultChangeEvent = { root: apiRoot, relativePath, event, source }
          vaultChangedCallbacks.forEach((callback) => callback(apiRoot, change))
        },
        wrapCleanup: (remove) => {
          const prior = vault.cleanup.bind(vault)
          vault.cleanup = () => {
            remove()
            prior()
          }
        },
      })
      const realVaultPath = (path: string) => {
        const mapped = vault.toRealPath(path)
        return isAbsolute(mapped) ? mapped : join(root, mapped)
      }
      const filesForRoot = async <T extends { path: string }>(requestedRoot: string, channel: string, here: () => T[]) => {
        const realRoot = realVaultPath(requestedRoot)
        const listed = await ipc.invoke<T[]>(channel, realRoot)
        if (resolve(realRoot) === resolve(root)) return here()
        return listed
          .map((file) => ({ ...file, path: vault.toDisplayPath(file.path) }))
          .sort((left, right) => compareCodePoints(left.path, right.path))
      }
      const api = {
        __vault: vault,
        // 64 GiB host so desktop UI tests keep the large-RAM default model.
        systemMemoryBytes: vi.fn(() => 64 * 1024 ** 3),
        // CW1: the platform's destructive confirm; Cancel unless a test answers it.
        confirmDestructive: vi.fn<PlatformApi['confirmDestructive']>(async () => ({ confirmed: false })),
        chooseVault: vi.fn(async () => apiRoot),
        chooseEvalFile: vi.fn(async () => null),
        chooseEvalConfigFile: vi.fn(async () => null),
        chooseEvalConfigSaveFile: vi.fn(async () => `${apiRoot}/eval-configs/custom.toml`),
        listFiles: vi.fn(async (requestedRoot: string) => filesForRoot(requestedRoot, 'vault:listFiles', () => vault.listFiles())),
        listMarkdown: vi.fn(async (requestedRoot: string) => filesForRoot(requestedRoot, 'vault:listMarkdown', () => vault.listMarkdown())),
        listChatFiles: vi.fn(async (requestedRoot: string) => filesForRoot(requestedRoot, 'vault:listChatFiles', () => vault.listChatFiles())),
        listEvalFiles: vi.fn(async (requestedRoot: string) => filesForRoot(requestedRoot, 'vault:listEvalFiles', () => vault.listEvalFiles())),
        readFile: vi.fn(async (path: string) => vault.readFile(path)),
        readBinaryFile: vi.fn(async (path: string) => vault.readBinaryFile(path)),
        fileExists: vi.fn(async (path: string) => {
          const realPath = assertInsideVault(root, vault.toRealPath(path))
          try {
            if (!statSync(realPath).isFile()) throw Object.assign(new Error(`EISDIR: not a regular file, stat '${path}'`), { code: 'EISDIR' })
            return true
          } catch (error) {
            if (errnoCode(error) === 'ENOENT') return false
            throw error
          }
        }),
        writeFile: vi.fn(async (path: string, content: string) => ipc.invoke('vault:writeFile', realVaultPath(path), content)),
        writeFileIfUnchanged: vi.fn(async (path: string, content: string, expectedRevision: string | null) => ipc.invoke('vault:writeFileIfUnchanged', realVaultPath(path), content, expectedRevision)),
        appendFile: vi.fn(async (path: string, content: string) => {
          const realPath = assertInsideVault(root, vault.toRealPath(path))
          const existing = existsSync(realPath) ? readFileSync(realPath, 'utf8') : ''
          vault.writeFile(path, existing + content)
          const change = { root: apiRoot, relativePath: slashPath(relative(root, realPath)), event: 'change' as const, source: 'local-ui' as const }
          queueChanged(realPath, 'change')
          vaultChangedCallbacks.forEach((callback) => callback(apiRoot, change))
          return { ok: true as const }
        }),
        writeBinaryFile: vi.fn(async (path: string, bytes: Uint8Array) => {
          vault.writeFile(path, bytes)
          queueChanged(assertInsideVault(root, vault.toRealPath(path)), 'change')
          return { ok: true as const }
        }),
        deleteFile: vi.fn(async (path: string) => {
          vault.deleteFile(path)
          const realPath = assertInsideVault(root, vault.toRealPath(path))
          const change = { root: apiRoot, relativePath: slashPath(relative(root, realPath)), event: 'unlink' as const, source: 'local-ui' as const }
          queueChanged(realPath, 'unlink')
          vaultChangedCallbacks.forEach((callback) => callback(apiRoot, change))
          return { ok: true as const }
        }),
        // Like the vault queue's move: a file or a folder, parents created, never over an existing path;
        // a missing source rejects with Node's ENOENT.
        moveFile: vi.fn(async (fromPath: string, toPath: string) => {
          const from = assertInsideVault(root, vault.toRealPath(fromPath))
          const to = assertInsideVault(root, vault.toRealPath(toPath))
          if (existsSync(to)) throw new Error(`EEXIST: file already exists, rename '${from}' -> '${to}'`)
          // statSync rejects a missing source with Node's ENOENT; files are copied, then the source removed.
          for (const file of statSync(from).isDirectory() ? walkFiles(from) : [from]) {
            await api.writeBinaryFile(relative(root, join(to, relative(from, file))), readFileSync(file))
          }
          vault.deleteFile(from)
          for (const [changed, event] of [[from, 'unlink'], [to, 'change']] as const) {
            queueChanged(changed, event)
            const change = { root: apiRoot, relativePath: slashPath(relative(root, changed)), event, source: 'local-ui' as const }
            vaultChangedCallbacks.forEach((callback) => callback(apiRoot, change))
          }
          return { ok: true as const }
        }),
        pathExists: vi.fn(async (path: string) => existsSync(assertInsideVault(root, vault.toRealPath(path)))),
        // The vault queue's batch for the tests: ops run in order over the mocks above; the first one that fails ends it.
        fileBatch: vi.fn(async (_batchRoot: string, ops: ReadonlyArray<{ type: string; path?: string; from?: string; to?: string; content?: string; createOnly?: boolean }>) => {
          for (const [failedOp, op] of ops.entries()) {
            try {
              if (op.type === 'write') {
                if (op.createOnly && existsSync(assertInsideVault(root, vault.toRealPath(op.path ?? '')))) return { ok: false as const, reason: 'exists' as const, failedOp }
                await api.writeFile(op.path ?? '', op.content ?? '')
              } else if (op.type === 'move') await api.moveFile(op.from ?? '', op.to ?? '')
              else await api.deleteFile(op.path ?? '')
            } catch {
              return { ok: false as const, reason: 'changed' as const, failedOp }
            }
          }
          return { ok: true as const }
        }),
        gitHistory: vi.fn(async (...args: Parameters<PlatformApi['gitHistory']>) => ipc.invoke<Awaited<ReturnType<PlatformApi['gitHistory']>>>('vault:gitHistory', realVaultPath(args[0]), args[1])),
        objectGitHistory: vi.fn(async (...args: Parameters<PlatformApi['objectGitHistory']>) => ipc.invoke<Awaited<ReturnType<PlatformApi['objectGitHistory']>>>('vault:objectGitHistory', realVaultPath(args[0]), realVaultPath(args[1]), args[2])),
        objectGitVersion: vi.fn(async (...args: Parameters<PlatformApi['objectGitVersion']>) => ipc.invoke<Awaited<ReturnType<PlatformApi['objectGitVersion']>>>('vault:objectGitVersion', realVaultPath(args[0]), realVaultPath(args[1]), args[2])),
        objectGitRestoreStatus: vi.fn(async (...args: Parameters<PlatformApi['objectGitRestoreStatus']>) => ipc.invoke<Awaited<ReturnType<PlatformApi['objectGitRestoreStatus']>>>('vault:objectGitRestoreStatus', realVaultPath(args[0]), realVaultPath(args[1]))),
        restoreObjectGitVersion: vi.fn(async (...args: Parameters<PlatformApi['restoreObjectGitVersion']>) => ipc.invoke<Awaited<ReturnType<PlatformApi['restoreObjectGitVersion']>>>('vault:restoreObjectGitVersion', realVaultPath(args[0]), realVaultPath(args[1]), args[2])),
        ...deviceIndex.platform,
        appendVaultLog: vi.fn(async () => ({ ok: true as const, path: `${apiRoot}/.poutine/logs/test.log`, count: 1 })),
        watchVault: vi.fn(async () => ({ ok: true as const })),
        unwatchVault: vi.fn(async () => ({ ok: true as const })),
        onVaultChanged: vi.fn((callback) => {
          vaultChangedCallbacks.add(callback)
          return () => vaultChangedCallbacks.delete(callback)
        }),
        onPowerEvent: vi.fn(() => () => undefined),
        checkBiometricAvailability: vi.fn(async () => ({ available: false, biometryType: 'none' as const })),
        authenticateWithBiometrics: vi.fn(async () => ({ success: false as const, reason: 'not-authenticated' as const })),
        providerKeyStatus: vi.fn(async () => ({ anthropic: false, openai: false, azure: false, openaiCompatible: false })),
        setProviderKey: vi.fn(async () => ({ ok: true as const })),
        deleteProviderKey: vi.fn(async () => ({ ok: true as const })),
        remoteSyncTokenStatus: vi.fn(async () => ({ saved: false })),
        setRemoteSyncToken: vi.fn(async () => ({ ok: true as const })),
        deleteRemoteSyncToken: vi.fn(async () => ({ ok: true as const })),
        transcribeAudio: vi.fn(async () => ({ text: 'transcribed audio', accepted: true })),
        readDocs: vi.fn(async () => ({ userGuide: '# User Guide', technicalGuide: '# Technical Guide' })),
        readGitBranch: vi.fn(async () => 'main'),
        readAppSettings: vi.fn(async () => ({ vaultPath: apiRoot })),
        writeAppSettings: vi.fn(async () => ({ ok: true as const })),
        writeAppSettingsEntries: vi.fn(async () => ({ ok: true as const })),
        onAppSettingsChanged: vi.fn(() => () => undefined),
        appSettingsRecovery: vi.fn(async () => ({ state: 'none' as const })),
        onNotice: vi.fn(() => () => undefined),
        onMainProcessError: vi.fn(() => () => undefined),
        saveWindowTabLayout: vi.fn(async () => ({ ok: true as const })),
        resetViewState: vi.fn(async () => ({ ok: true as const })),
        browserExtensionStatus: vi.fn(async () => ({ latestVersion: '0.1.8', browsers: [] })),
        openBrowserExtensionInstaller: vi.fn(async () => ({ ok: true })),
        openBrowserExtensionTarget: vi.fn(async () => ({ ok: true as const })),
        macShareExtensionStatus: vi.fn(async () => ({ available: true, registered: true, enabled: true })),
        openMacShareExtensionInstaller: vi.fn(async () => ({ ok: true })),
        openMacShareExtensionTarget: vi.fn(async () => ({ ok: true as const })),
        requestNotificationPermission: vi.fn(async () => ({ granted: true as const })),
        isFocused: vi.fn(async () => true),
        notify: vi.fn(async () => ({ ok: true as const })),
        revealVault: vi.fn(async () => ({ ok: true as const })),
        backupVaultGitRepo: vi.fn(async () => ({ ok: true as const, path: join(dirname(root), `${basename(root)}-git-repo-260602-123456.tgz`) })),
        listVaultGitRepoArchives: vi.fn(async () => ({ ok: true as const, archives: [], extracts: [] })),
        extractVaultGitRepoArchive: vi.fn(async () => ({ ok: true as const, path: join(dirname(root), `${basename(root)}-git-repo-260602-123456.unpacked`) })),
        restoreVaultGitRepoArchiveExtract: vi.fn(async () => ({ ok: true as const, backupPath: join(dirname(root), `${basename(root)}-git-repo-260602-123457.tgz`) })),
        restoreVaultGitRepoArchiveExtractFresh: vi.fn(async () => ({ ok: true as const, backupPath: join(dirname(root), `${basename(root)}-git-repo-260602-123457.tgz`) })),
        exportDiagnosticBundle: vi.fn(async (): Promise<{ ok: true; path: string } | { ok: false; reason: 'cancelled' }> => ({ ok: true, path: join(root, 'diagnostics.zip') })),
        onAppCommand: vi.fn(() => () => undefined),
        appendPowerLog: vi.fn(async () => ({ ok: true as const })),
        reopenApp: vi.fn(async () => ({ ok: true as const })),
        newWindow: vi.fn(async () => ({ ok: true as const })),
        isAlwaysOnTop: vi.fn(async () => false),
        setAlwaysOnTop: vi.fn(async (pinned: boolean) => ({ ok: true as const, pinned })),
        isWindowFullScreen: vi.fn(async () => false),
        onWindowFullScreenChanged: vi.fn(() => () => undefined),
        restartOllama: vi.fn(async () => ({ ok: true as const })),
      } as unknown as TestVaultApi
      readSettings = () => api.readAppSettings()
      Object.defineProperty(window, 'poutine', { configurable: true, value: api })
      return api
    },
    async rebuildIndex(options = {}) {
      const previousApi = window.poutine
      if (!previousApi || (previousApi as { __vault?: TestVault }).__vault !== vault) vault.installElectronApi()
      const indexRoot = rootAlias ?? root
      const [vaultLoadResult, chats] = await Promise.all([loadFullVaultForReindex(indexRoot), loadVaultChatMetadata(indexRoot)])
      const { index } = await createWorkspaceIndex(indexRoot, vaultLoadResult.sessions, chats, vaultLoadResult.objects)
      if (options.writeIndex?.() ?? true) await testDeviceIndex().build(root)
      return { index, errors: vaultLoadResult.errors }
    },
    initGit() {
      vault.git(['init', '-b', 'main'])
      vault.git(['config', 'user.email', 'tests@example.invalid'])
      vault.git(['config', 'user.name', 'Poutine Tests'])
    },
    git(args) {
      return execFileSync(gitBin, args, { cwd: root, encoding: 'utf8', env: hardenedGitEnv(process.env) }).trim()
    },
    gitStatus() {
      return vault.git(['status', '--short'])
    },
    gitLog() {
      return vault.git(['log', '--oneline', '--decorate', '--all'])
    },
    commitAll(message = 'Seed test vault') {
      vault.git(['add', '-A'])
      return vault.git(['commit', '-m', message])
    },
    toRealPath(path) {
      if (rootAlias && (path === rootAlias || path.startsWith(`${rootAlias}/`))) {
        return `${root}${path.slice(rootAlias.length)}`
      }
      return path
    },
    toDisplayPath(path) {
      const realPath = resolve(path)
      if (!rootAlias) return realPath
      const resolvedRoot = resolve(root)
      if (realPath === resolvedRoot) return rootAlias
      const prefix = `${resolvedRoot}${sep}`
      if (!realPath.startsWith(prefix)) return path
      return `${rootAlias}${realPath.slice(resolvedRoot.length).split(sep).join('/')}`
    },
  } satisfies TestVault

  if (!(options.objects ?? []).some((entry) => entry.kind === 'project' && entry.object.id === inboxProjectId)) {
    vault.writeObject('project', inboxProjectRecord('2026-05-11T10:00:00.000Z'))
  }
  for (const entry of options.objects ?? []) vault.writeObject(entry.kind, entry.object)
  for (const chat of options.chats ?? []) vault.writeChat(chat)
  for (const [name, content] of Object.entries(options.settings ?? {})) vault.writeSettings(name, content)
  for (const [path, content] of Object.entries(options.assets ?? {})) vault.writeAsset(path, content)
  for (const [path, content] of Object.entries(options.files ?? {})) vault.writeFile(path, content)
  if (options.git) vault.initGit()
  if (cleanupEnabled) activeVaults.add(vault)
  return vault
}

export function createSeededTestVault(options: TestVaultOptions = {}) {
  return createTestVault({
    ...options,
    objects: [
      { kind: 'person', object: seededPerson() },
      { kind: 'project', object: seededProject() },
      { kind: 'task', object: seededTask() },
      { kind: 'note', object: seededNote() },
      ...options.objects ?? [],
    ],
    chats: [defaultChat(), ...options.chats ?? []],
  })
}

async function loadVaultChatMetadata(root: string): Promise<VaultChatMetadata[]> {
  const files = window.poutine ? await window.poutine.listChatFiles(root) : []
  const rows: VaultChatMetadata[] = []
  for (const file of files) {
    try {
      const chat = parseVaultChat(await window.poutine!.readFile(file.path))
      let messages = chat.messages
      if (messages.length === 0) {
        try {
          const jsonlPath = file.path.replace(/\.json$/, '.jsonl')
          messages = parseVaultMessages(await window.poutine!.readFile(jsonlPath))
        } catch {
          // No JSONL file yet
        }
      }
      rows.push({
        remoteId: chat.id,
        archived: chat.archived === true,
        title: chat.title,
        pinned: chat.pinned === true,
        updatedAt: chat.updatedAt,
        messageCount: messages.length,
        path: file.path,
      })
    } catch {
      // Corrupt chats are covered by callers that explicitly read the file.
    }
  }
  return rows
}
