import { personEmails } from '../domain/personRecord'
import { mailboxKey } from '../domain/personEmail'
import { personDuplicateSuggestions } from '../domain/personDuplicateSuggestions'
import { objectReferenceIdSetsByKind } from '../domain/objectReferenceSets'
import { objectSchemas, vaultPathForObject } from '../domain/objectSchemas'
import { maxParentDepth, parentChainProblems } from '../domain/selfParentTree'
import { isSourceRecord, isNoteRecord, isPaperRecord, isProjectRecord, isTaskRecord, isTranscriptRecord, recordsByKind } from '../domain/workspaceObjects'
import { listVaultFiles, relativeVaultPath, type VaultFileEntry } from '../services/vaultFileBrowser'
import { platformApi } from '../platform/platformApi'
import type { SourceRecord, NoteRecord, ObjectKind, PersonRecord, WorkspaceObject } from '../domain/types'
import type { WorkspaceIndexSearchRow } from '../services/sqliteIndex'
import type { ReadModelReader } from '../services/readModel/client/types'
import { resolveReadModelView } from '../services/readModel/client/resolveView'
import { emptyLocalIntegrityIndexSnapshot, localIntegrityIndexSnapshot, type LocalIntegrityIndexSnapshot } from './localIntegrityIndexRows'
import { orphanedPaperRowFindings } from './paperRowIntegrity'
import type { IntegrityCategory, IntegrityFinding, IntegritySeverity } from './integrityFinding'
import { pushToMapList } from '../domain/mapList'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { objectKindForVaultRelativePath } from '../services/readModel/objectFileValidation'
import { errorMessageOr } from '../domain/errors.ts'
import { pathBaseName } from '../domain/vaultPathIdentity'
import { logRuntimeError } from '../services/logger'
import { trimTrailingSlashes } from '../domain/trailingTrim'
import { nowDate } from '../domain/dateKeys'

export type { IntegrityCategory, IntegrityFinding }

export type LocalIntegrityReport = {
  checkedAt: string
  status: 'clean' | 'issues' | 'unavailable'
  findings: IntegrityFinding[]
  summary: Record<IntegrityCategory, number>
  scannedFileCount: number
  indexedObjectCount: number
}

export type LocalIntegrityInput = {
  vaultPath: string
  workspaceObjects: readonly WorkspaceObject[]
  /** What the index holds (`localIntegrityIndexSnapshot`); null: no index to check against. */
  indexSnapshot: LocalIntegrityIndexSnapshot | null
  files?: readonly VaultFileEntry[]
  invalidToml?: readonly IntegrityFinding[]
  gitDirtyPaths?: readonly string[]
  gitStatusUnavailableReason?: string
  now?: string
}

const integrityCategories: IntegrityCategory[] = [
  'missing-reference',
  'orphaned-page-row',
  'invalid-toml',
  'unindexed-file',
  'dirty-git',
  'duplicate-id',
  'broken-asset',
  'parent-cycle',
  'parent-depth',
]

export type LocalIntegrityCheckInput = Omit<LocalIntegrityInput, 'indexSnapshot' | 'files' | 'invalidToml' | 'gitDirtyPaths' | 'gitStatusUnavailableReason'> & {
  /** The window's read model of the vault (the device index): what the index holds. */
  readModel: ReadModelReader | null
}

export async function runLocalIntegrityCheck(input: LocalIntegrityCheckInput): Promise<LocalIntegrityReport> {
  const api = platformApi()
  const files = api?.listFiles ? await listVaultFiles(input.vaultPath) : []
  const invalidToml = await invalidTomlFindings(input.readModel)
  const gitStatus = await gitDirtyState(input.vaultPath, files)

  // What the device index holds, read through the window's read model (READ-7).
  let indexSnapshot: LocalIntegrityIndexSnapshot | null = null
  if (input.readModel) {
    const snapshot = await resolveReadModelView(input.readModel, (view) => localIntegrityIndexSnapshot(view))
      .catch((error: unknown) => { logRuntimeError('index.integrity_snapshot_failed', error); return emptyLocalIntegrityIndexSnapshot })
    indexSnapshot = snapshot.available ? snapshot : null
  }
  return buildLocalIntegrityReport({
    vaultPath: input.vaultPath,
    workspaceObjects: input.workspaceObjects,
    ...(input.now ? { now: input.now } : {}),
    indexSnapshot,
    files,
    invalidToml,
    gitDirtyPaths: gitStatus.dirtyPaths,
    gitStatusUnavailableReason: gitStatus.reason,
  })
}

export function buildLocalIntegrityReport(input: LocalIntegrityInput): LocalIntegrityReport {
  const files = input.files ?? []
  const indexSnapshot = input.indexSnapshot ?? emptyLocalIntegrityIndexSnapshot
  const findings = [
    ...missingReferenceFindings(input.workspaceObjects, indexSnapshot.chatRows, input.indexSnapshot !== null),
    ...orphanedPaperRowFindings(input.workspaceObjects, objectFinding),
    ...(input.invalidToml ?? []),
    ...unindexedFileFindings(files, input.workspaceObjects),
    ...dirtyGitFindings(input.gitDirtyPaths ?? [], input.gitStatusUnavailableReason),
    ...duplicateFindings(input.workspaceObjects),
    ...brokenAssetFindings(input.vaultPath, input.workspaceObjects, files),
    ...parentChainFindings(input.workspaceObjects),
  ]
  const summary = Object.fromEntries(integrityCategories.map((category) => [category, findings.filter((finding) => finding.category === category).length])) as Record<IntegrityCategory, number>
  return {
    checkedAt: input.now ?? nowDate().toISOString(),
    status: findings.some((item) => item.severity === 'error' || item.severity === 'warning') ? 'issues' : 'clean',
    findings,
    summary,
    scannedFileCount: files.length,
    indexedObjectCount: indexSnapshot.indexedObjectCount,
  }
}

/** A2: a project or task parent cycle, or a chain deeper than the limit, that a sync merge or a hand
 *  edit left (the write path refuses both). Reported only, never repaired: "Fix parent" opens the object. */
function parentChainFindings(objects: readonly WorkspaceObject[]) {
  const projects = objects.filter(isProjectRecord)
  const tasks = objects.filter(isTaskRecord)
  const byId = new Map<string, WorkspaceObject>([...projects, ...tasks].map((object) => [object.id, object]))
  return [
    ...parentChainProblems(projects, (project) => project.parentProjectId ?? ''),
    ...parentChainProblems(tasks, (task) => task.parentTaskId ?? ''),
  ].flatMap(({ id, problem, depth }) => {
    const object = byId.get(id)
    if (!object) return []
    return problem === 'cycle'
      ? [objectFinding(object, 'parent-cycle', 'error', 'Parent cycle', `${id} is in a parent cycle: it sits below itself. Change its parent.`)]
      : [objectFinding(object, 'parent-depth', 'error', `Parent depth over ${maxParentDepth}`, `${id} sits ${depth} levels deep; the limit is ${maxParentDepth}. Move it higher.`)]
  })
}

/**
 * The object files that do not parse (PF9): one read-model operation, which the index owner's
 * reader answers by reading and parsing every object file itself; the window gets findings only.
 */
async function invalidTomlFindings(readModel: ReadModelReader | null): Promise<IntegrityFinding[]> {
  const unavailable = (reason: string) => [integrityFinding('invalid-toml', 'warning', 'TOML check unavailable', reason)]
  if (!readModel) return unavailable('The vault index is not open, so object files cannot be validated.')
  const kinds = Object.keys(objectSchemas) as ObjectKind[]
  const validation = await readModel.query('validateObjects', { kinds })
    .catch((error: unknown) => ({ available: false as const, reason: plainErrorCause(error) }))
  if (!validation.available) return unavailable(validation.reason)
  return validation.findings.map((finding) => integrityFinding('invalid-toml', 'error', `Invalid ${finding.kind} file`, finding.message, {
    path: finding.path,
    objectKind: finding.kind,
  }))
}

async function gitDirtyState(vaultPath: string, files: readonly VaultFileEntry[]) {
  const api = platformApi()
  if (!api?.objectGitRestoreStatus) return { dirtyPaths: [], reason: 'Git status check is unavailable in this app build.' }
  const statusPath = files[0]?.path ?? `${trimTrailingSlashes(vaultPath)}/.gitignore`
  try {
    const status = await api.objectGitRestoreStatus(vaultPath, statusPath)
    if (!status.ok) return { dirtyPaths: [], reason: status.reason }
    return { dirtyPaths: status.dirtyPaths, reason: '' }
  } catch (error) {
    return { dirtyPaths: [], reason: errorMessageOr(error, 'Unable to check Git status.') }
  }
}

function missingReferenceFindings(objects: readonly WorkspaceObject[], indexRows: readonly WorkspaceIndexSearchRow[], checkChatReferences: boolean) {
  const idsByKind = objectReferenceIdSetsByKind(recordsByKind(objects), indexRows.filter((row) => row.kind === 'chat'))
  const output: IntegrityFinding[] = []
  const add = (owner: WorkspaceObject, targetKind: keyof typeof idsByKind, targetId: string | undefined, field: string) => {
    if (!targetId || idsByKind[targetKind].has(targetId)) return
    output.push(objectFinding(owner, 'missing-reference', 'error', `Missing ${targetKind} reference`, `${owner.id}.${field} points to ${targetId}, but that ${targetKind} does not exist.`))
  }
  for (const object of objects) {
    if (isProjectRecord(object)) {
      add(object, 'person', object.ownerId, 'ownerId')
      object.members.forEach((id) => add(object, 'person', id, 'members'))
      add(object, 'project', object.parentProjectId, 'parentProjectId')
    } else if (isTaskRecord(object)) {
      object.assignees.forEach((id) => add(object, 'person', id, 'assignees'))
      add(object, 'project', object.projectId, 'projectId')
      add(object, 'task', object.parentTaskId, 'parentTaskId')
      add(object, 'transcript', object.transcriptId, 'transcriptId')
      add(object, 'source', object.sourceId, 'sourceId')
      if (checkChatReferences) add(object, 'chat', object.sourceChatId, 'sourceChatId')
      add(object, 'paper', object.sourcePaperId, 'sourcePaperId')
    } else if (isNoteRecord(object)) {
      object.people.forEach((id) => add(object, 'person', id, 'people'))
      add(object, 'project', object.projectId, 'projectId')
      add(object, 'task', object.taskId, 'taskId')
      add(object, 'transcript', object.transcriptId, 'transcriptId')
      add(object, 'source', object.sourceId, 'sourceId')
      if (checkChatReferences) add(object, 'chat', object.sourceChatId, 'sourceChatId')
      add(object, 'paper', object.sourcePaperId, 'sourcePaperId')
    } else if (isTranscriptRecord(object)) {
      object.participants.forEach((id) => add(object, 'person', id, 'participants'))
      add(object, 'project', object.projectId, 'projectId')
      add(object, 'task', object.taskId, 'taskId')
    } else if (isPaperRecord(object)) {
      object.participants.forEach((id) => add(object, 'person', id, 'participants'))
      add(object, 'project', object.projectId, 'projectId')
      add(object, 'task', object.taskId, 'taskId')
    } else if (isSourceRecord(object)) {
      add(object, 'project', object.projectId, 'projectId')
    }
  }
  return output
}

function unindexedFileFindings(files: readonly VaultFileEntry[], workspaceObjects: readonly WorkspaceObject[]) {
  // Compare by object ID derived from the filename rather than by path string.
  // Path-based comparison against SQLite kind-table rows is fragile: the kind
  // table skips re-inserting rows when the source hash is unchanged (even if
  // the vault root changed), leaving stale absolute paths that no longer strip
  // correctly. Comparing against workspaceObjects is reliable — if an object
  // is loaded in memory it is accessible to the user, which is the meaningful
  // definition of "indexed" from the user's perspective.
  const loadedIds = new Set(workspaceObjects.map((obj) => obj.id))
  return files
    .filter((file) => objectKindForVaultRelativePath(file.relativePath))
    .filter((file) => {
      const kind = objectKindForVaultRelativePath(file.relativePath)!
      const ext = `.${objectSchemas[kind].fileExtension}`
      const fileName = pathBaseName(file.relativePath)
      const id = fileName.endsWith(ext) ? fileName.slice(0, -ext.length) : null
      return id !== null && !loadedIds.has(id)
    })
    .map((file) => integrityFinding('unindexed-file', 'warning', 'Object file not loaded', `${file.relativePath} exists on disk but was not loaded into the workspace.`, {
      path: file.relativePath,
      objectKind: objectKindForVaultRelativePath(file.relativePath) ?? undefined,
    }))
}

function dirtyGitFindings(dirtyPaths: readonly string[], unavailableReason = '') {
  if (dirtyPaths.length > 0) return dirtyPaths.map((path) => integrityFinding('dirty-git', 'warning', 'Uncommitted Git change', `${path} has uncommitted changes in the vault Git repository.`, {
    path,
  }))
  if (unavailableReason) return [integrityFinding('dirty-git', 'info', 'Git status unavailable', unavailableReason)]
  return []
}

function duplicateFindings(objects: readonly WorkspaceObject[]) {
  const byId = duplicatesBy(objects, (object) => object.id)
  const groups = recordsByKind(objects)
  return [
    ...byId.map(([id, matches]) => integrityFinding('duplicate-id', 'error', 'Duplicate object ID', `${id} appears ${matches.length} times.`, {
      objectId: id,
    })),
    // Suggestions only (never merged automatically, FR69): one address on
    // several people (never a placeholder or role address alone, FR70), one
    // Gmail mailbox behind two addresses, or an emailless person named like
    // exactly one person with an email. People without email are valid on their own.
    ...possibleDuplicatePeopleFindings(groups.person),
  ]
}

function possibleDuplicatePeopleFindings(people: readonly PersonRecord[]) {
  const emailsOf = new Map(people.map((person) => [person.id, personEmails(person)]))
  return personDuplicateSuggestions(people).map((suggestion) => {
    const ids = suggestion.personIds
    let detail: string
    if (suggestion.reason === 'same-email') {
      detail = `${suggestion.key} is on ${ids.length} people (${ids.join(', ')}). Merge them if they are one person.`
    } else if (suggestion.reason === 'same-mailbox') {
      const addresses = ids.flatMap((id) => (emailsOf.get(id) ?? []).filter((email) => mailboxKey(email) === suggestion.key))
      detail = `${addresses.join(' and ')} reach the same Gmail mailbox (${ids.join(', ')}). Merge them if they are one person.`
    } else {
      const withEmail = ids.find((id) => (emailsOf.get(id) ?? []).length > 0) ?? ids[0] ?? ''
      const without = ids.find((id) => id !== withEmail) ?? ids[1] ?? ''
      detail = `${without} has no email and the same name as ${withEmail} (${emailsOf.get(withEmail)?.[0] ?? ''}). Add the email or merge them if they are one person.`
    }
    return integrityFinding('duplicate-id', 'info', 'Possible duplicate people', detail, { objectId: ids[0] })
  })
}

function brokenAssetFindings(vaultPath: string, objects: readonly WorkspaceObject[], files: readonly VaultFileEntry[]) {
  const filePaths = new Set(files.map((file) => file.relativePath))
  const output: IntegrityFinding[] = []
  for (const object of objects) {
    if (isSourceRecord(object)) {
      documentAssetReferences(object).forEach(({ field, path }) => {
        const relative = assetRelativePath(vaultPath, path)
        if (relative && !filePaths.has(relative)) output.push(assetFinding(object, field, relative))
      })
    } else if (isNoteRecord(object)) {
      markdownImageSources(object.body).forEach((source) => {
        const relative = noteAssetRelativePath(object.id, source)
        if (relative && !filePaths.has(relative)) output.push(assetFinding(object, 'body', relative))
      })
    }
  }
  return output
}

function documentAssetReferences(source: SourceRecord) {
  return [
    { field: 'readableHtmlPath', path: source.readableHtmlPath },
    { field: 'readableMarkdownPath', path: source.readableMarkdownPath },
    { field: 'screenshotPath', path: source.screenshotPath },
    { field: 'screenshotThumbPath', path: source.screenshotThumbPath },
    { field: 'assetPath', path: source.assetPath },
  ].filter((item): item is { field: string; path: string } => Boolean(item.path))
}

function markdownImageSources(body: string) {
  const sources: string[] = []
  const imagePattern = /!\[[^\]]*]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  let match: RegExpExecArray | null
  while ((match = imagePattern.exec(body))) {
    const source = match[1]?.trim()
    if (source && !/^(https?:|data:|file:|poutine:\/\/)/i.test(source)) sources.push(source)
  }
  return sources
}

function noteAssetRelativePath(noteId: string, source: string) {
  const clean = source.replace(/^\/+/u, '')
  if (!clean || clean.startsWith('../')) return ''
  if (clean.startsWith('note/assets/')) return clean
  if (clean.startsWith('assets/')) return `note/${clean}`
  return `note/assets/${noteId}/${clean}`
}

function assetRelativePath(vaultPath: string, path: string) {
  const clean = relativeVaultPath(vaultPath, path).replace(/^\/+/u, '')
  return clean || ''
}

function assetFinding(object: NoteRecord | SourceRecord, field: string, path: string): IntegrityFinding {
  return objectFinding(object, 'broken-asset', 'warning', 'Broken asset link', `${object.id}.${field} points to missing asset ${path}.`)
}

function objectFinding(
  object: WorkspaceObject,
  category: IntegrityCategory,
  severity: IntegritySeverity,
  title: string,
  detail: string,
): IntegrityFinding {
  return integrityFinding(category, severity, title, detail, {
    path: objectPathFor(object),
    objectId: object.id,
    objectKind: objectKindForObject(object),
  })
}

function duplicatesBy<T>(values: readonly T[], keyFor: (value: T) => string) {
  const byKey = new Map<string, T[]>()
  for (const value of values) {
    const key = keyFor(value)
    if (!key) continue
    pushToMapList(byKey, key, value)
  }
  return [...byKey.entries()].filter(([, matches]) => matches.length > 1)
}

function objectKindForObject(object: WorkspaceObject): ObjectKind {
  if (isProjectRecord(object)) return 'project'
  if (isTaskRecord(object)) return 'task'
  if (isNoteRecord(object)) return 'note'
  if (isTranscriptRecord(object)) return 'transcript'
  if (isPaperRecord(object)) return 'paper'
  if (isSourceRecord(object)) return 'source'
  return 'person'
}

function objectPathFor(object: WorkspaceObject) {
  return vaultPathForObject(objectKindForObject(object), object.id)
}

function integrityFinding(
  category: IntegrityCategory,
  severity: IntegritySeverity,
  title: string,
  detail: string,
  extra: Omit<Partial<IntegrityFinding>, 'id' | 'category' | 'severity' | 'title' | 'detail'> = {},
): IntegrityFinding {
  return finding({
    category,
    severity,
    title,
    detail,
    ...extra,
  })
}

function finding(input: Omit<IntegrityFinding, 'id'>): IntegrityFinding {
  const stable = [input.category, input.title, input.path ?? '', input.objectId ?? '', input.detail].join(':')
  return { ...input, id: stable }
}
