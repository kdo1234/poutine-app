import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'

import { join, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { TeamRecord } from '../../domain/types'
import { noteRecordFixture, personRecordFixture, projectRecordFixture, taskRecordFixture } from '../../test/recordFixtures'
import { nodeTestIndex, recordingConnection } from '../../test/readModelTestDb'
import { readModelOps, runReadModelOp, type ReadModelOpArgs, type ReadModelOpName } from './client/ops'
import { openNodeSqliteConnection } from './nodeSqliteConnection'
import type { SqlConnection, SqlParam } from './sqlConnection'
import { readModelDb, sameVaultSql, vaultScopeSql, type ReadModelDb } from './vaultScope'
import { readModelKindConfigs } from './config'
import { listSqlAlias } from './listSql'
import { readModelListBodyField } from './schema'
import { objectListReadModelSortFields } from '../../domain/objectListConfig'
import type { ReadModelListKind } from './types'
import { useTempDirs } from '../../test/tempDirs'
import { at } from '../../test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

/** True when the source names `workspaceObjects`, ignoring an `import type { ... } from '.../workspaceObjects'` statement: a type import cannot scan anything. */
function usesWorkspaceObjects(source: string): boolean {
  return /\bworkspaceObjects\b/.test(source.replace(/^import type \{[^}]*\} from '[^']*\/workspaceObjects'/gm, ''))
}

function sourceFilesUnder(dir: string): string[] {
  const entries = readdirSync(dir)
  return entries.flatMap((entry) => {
    const path = `${dir}/${entry}`
    const stat = statSync(path)
    if (stat.isDirectory()) return sourceFilesUnder(path)
    if (!/\.(ts|tsx)$/.test(path)) return []
    if (/\.(test|spec)\.(ts|tsx)$/.test(path)) return []
    return [path]
  })
}

/**
 * `source.indexOf(marker)` that fails loudly. A guard slices source between markers; a marker
 * that was renamed or removed makes indexOf return -1, so the slice is one character (or the
 * whole tail) and every `not.toMatch` on it passes while checking nothing.
 */
function markerIndex(source: string, marker: string, from?: number): number {
  const index = source.indexOf(marker, from)
  if (index < 0) throw new Error(`guard marker ${JSON.stringify(marker)} is not in the source any more: point the guard at the code's current shape`)
  return index
}

// Principle IDs: READ-1 (bounded read-model queries), with KIND-2, APP-2 and STORE-2 checks
// below (docs/technical-guide.md#architecture-principles); a failure names the rule it guards.
describe('READ-1 read-model no-broad-scan guards (also KIND-2, APP-2, STORE-2)', () => {
  it('keeps migrated task read-model modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/taskReadModelRows.ts',
      'src/app/taskListPanelModel.ts',
      'src/app/slashReferenceResolver.ts',
      'src/app/listPanelBodies.tsx',
      'src/app/taskPanelModel.ts',
      'src/components/TaskObjectPanel.tsx',
      'src/app/projectPanelModel.ts',
      'src/app/personPanelModel.ts',
      'src/components/TranscriptObjectPanel.tsx',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchTasks\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bworkspaceObjects\b/)
    expect(source).not.toMatch(/\bqueryTaskListRows\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
  })

  it('keeps workspaceObjects restricted to full-object mutation and local-integrity bridges', () => {
    const allowedFiles = new Set([
      'src/app/AppShellInner.tsx',
      'src/app/buildWorkspacePanelOutletDeps.ts',
      'src/app/contexts/VaultRecordsContext.tsx',
      // The records owner's Api type module (CH15): declares the same workspaceObjects contract.
      'src/app/contexts/VaultRecordsContextTypes.ts',
      'src/app/localIntegrity.ts',
      // localIntegrity.ts's paper-row checks (the same full-vault integrity pass), paper-owned (KIND-2).
      'src/app/paperRowIntegrity.ts',
      // A mounted vault's records owner (multi-vault runtime): it holds the vault's
      // objects like VaultRecordsContext does for the primary — no list/search scans.
      'src/app/mountedVaultRuntime.ts',
      'src/app/mountedVaultRuntimeBoot.ts',
      // The native page editor looks up the open page's objects in the vault it was opened in.
      'src/app/useNativePaperEditorEvents.ts',
      'src/components/LocalIntegrityPanel.tsx',
      'src/components/panels/UtilityPanel.tsx',
    ])
    const matches = sourceFilesUnder('src')
      .filter((file) => usesWorkspaceObjects(readFileSync(file, 'utf8')))
      .sort()

    expect(matches).toEqual([...allowedFiles].sort())
  })

  it('skips a type import of the workspaceObjects module, and nothing else', () => {
    expect(usesWorkspaceObjects("import type { KindRecords } from '../domain/workspaceObjects'\n")).toBe(false)
    expect(usesWorkspaceObjects("import type {\n  KindRecords,\n} from '../domain/workspaceObjects'\n")).toBe(false)
    expect(usesWorkspaceObjects("import { recordsByKind } from '../domain/workspaceObjects'\n")).toBe(true)
    expect(usesWorkspaceObjects("import type { KindRecords } from '../domain/workspaceObjects'\nconst x = ctx.workspaceObjects\n")).toBe(true)
  })

  // Loaded record arrays (`taskRecords`, `projectRecords`, …) hold only what the boot and the
  // capped lists loaded, so lists, pickers, counts, label resolution and lookups built by scanning
  // them undercount. This ratchet fails when a file gains a `*Records.filter/find/map/…` call: use a
  // read-model query (src/services/readModel/, src/app/*ReadModelRows, objectReferenceResolution.ts,
  // referenceOptionSearch.ts) instead. A genuine single-object or open-panel use (the open panel's
  // own record, the previous version of the object being saved, a merge over the objects it read)
  // gets an allowance with the reason. Allowances are exact: lower one when scans are removed.
  const loadedRecordScanPattern = /\b(?:[a-zA-Z]*Records|records\??\.[a-z]+)\??\.(filter|find|map|some|flatMap|reduce|forEach|every|findIndex)\(/g
  const loadedRecordScanAllowance: Record<string, { scans: number; reason: string }> = {
      'src/app/kindHooks/person.ui.ts': { scans: 1, reason: 'the open person panel\'s own record, looked up by id for its title' },
      'src/app/kindHooks/project.ui.tsx': { scans: 2, reason: 'the open project panel\'s own record by id, for the editor state and the panel title' },
      'src/app/kindHooks/transcript.ui.ts': { scans: 1, reason: 'the open transcript panel\'s own record, looked up by id for its title' },
      'src/app/orchestrators/noteOrchestrators.ts': { scans: 1, reason: 'a merge takes the selected notes loaded-first and reads the rest fresh' },
      'src/app/orchestrators/personOrchestrators.ts': { scans: 1, reason: 'the person a panel save names by id: the save looks up that one loaded person (else reads its file)' },
      'src/app/orchestrators/projectOrchestrators.ts': { scans: 2, reason: 'the open project panel\'s own record by its id (delete, save and rename)' },
      'src/app/orchestrators/taskOrchestrators.ts': { scans: 2, reason: 'a merge takes the selected tasks loaded-first and reads the rest fresh' },
      'src/app/personDirectory.ts': { scans: 1, reason: 'loaded people (fresher: unsaved edits) keyed by id, overlaid on the bounded person-index answers' },
      'src/app/taskSnoozeActions.ts': { scans: 1, reason: 'the snoozed task, loaded-first, read fresh otherwise' },
      'src/app/transcriptPanelHelpers.ts': { scans: 1, reason: 'the open transcript panel\'s own record' },
      'src/app/workspacePanelDraft.ts': { scans: 2, reason: 'the open person/project panel\'s own record for its base draft' },
      'src/components/GenericSchemaObjectPanel.tsx': { scans: 1, reason: 'the open panel\'s blank-record fallback from its own loaded record' },
      'src/domain/objectEditorState.ts': { scans: 10, reason: 'editor state of an open panel: its own loaded record and whether it is loaded' },
  }

  function loadedRecordScanViolations(countsByFile: Record<string, number>, allowance: Record<string, { scans: number }>) {
    return Object.entries(countsByFile)
      .filter(([file, count]) => count > (allowance[file]?.scans ?? 0))
      .map(([file, count]) => `READ-1 ${file}: ${count} loaded-record scans (allowed ${allowance[file]?.scans ?? 0})`)
  }

  function loadedRecordScanCounts() {
    return Object.fromEntries(sourceFilesUnder('src')
      .filter((file) => !file.startsWith('src/test/'))
      .map((file) => [file, readFileSync(file, 'utf8').match(loadedRecordScanPattern)?.length ?? 0] as const)
      .filter(([, count]) => count > 0))
  }

  it('flags a new loaded-record scan in a file without an allowance', () => {
    const source = 'const options = projectRecords.map((project) => project.name)\nconst found = taskRecords.find((task) => task.id === id)'
    const count = source.match(loadedRecordScanPattern)?.length ?? 0
    expect(loadedRecordScanViolations({ 'src/app/newPicker.ts': count }, loadedRecordScanAllowance)).toEqual(['READ-1 src/app/newPicker.ts: 2 loaded-record scans (allowed 0)'])
  })

  it('counts a scan over the keyed records map, optional chains included', () => {
    const source = 'deps.records.project.find((p) => p.id === id)\nrecords.task?.map((t) => t.id)\nrecords?.note.some(Boolean)\nrecords.person.length'
    expect(source.match(loadedRecordScanPattern)?.length ?? 0).toBe(3)
  })

  it('states the allowed loaded-record scan count in the READ-1 Known gap (docs/technical-guide.md)', () => {
    const scans = Object.values(loadedRecordScanAllowance).reduce((sum, entry) => sum + entry.scans, 0)
    expect(readFileSync('docs/technical-guide.md', 'utf8')).toContain(`${scans} allowed loaded-record scans in ${Object.keys(loadedRecordScanAllowance).length} files`)
  })

  it('ratchets loaded-record scans (*Records.filter/find/map) so lists, pickers and counts stay on the read model', () => {
    expect(loadedRecordScanViolations(loadedRecordScanCounts(), loadedRecordScanAllowance)).toEqual([])
  })

  it('keeps every loaded-record scan allowance exact and explained', () => {
    const counts = loadedRecordScanCounts()
    const stale = Object.entries(loadedRecordScanAllowance)
      .filter(([file, entry]) => (counts[file] ?? 0) !== entry.scans)
      .map(([file, entry]) => `${file}: allowed ${entry.scans}, found ${counts[file] ?? 0}`)
    expect(stale).toEqual([])
    expect(Object.entries(loadedRecordScanAllowance).filter(([, entry]) => entry.reason.trim().length < 20).map(([file]) => file)).toEqual([])
  })

  // A project is identified by its id only (READ-1, APP-2). Its name is display data: two projects can
  // share one and a rename changes it, so a `projects.find((project) => project.name === name)` finds the
  // wrong project or none. Panels, drafts, deletes and saves name a project by id; a typed name resolves
  // through the read model (objectReferenceResolution.ts, projectNameReadModel.ts), never over loaded records.
  const projectNameLookupPattern = /\b\w*[pP]roject\w*\??\.(?:find|filter|some|every|findIndex|findLast)\(\s*\(?\s*(\w+)[^)=]*\)?\s*=>[^\n]*(?:\b\1\.name\s*===|===\s*\1\.name\b)/g

  function projectNameLookups(file: string, source: string) {
    return (source.match(projectNameLookupPattern) ?? []).map((match) => `READ-1 ${file}: project looked up by name (${match}) — look it up by id`)
  }

  it('flags a project looked up by name in every spelling', () => {
    expect([
      'projectRecords.find((item) => item.name === project)',
      'ctx.projectRecords.find((project) => projectId ? project.id === projectId : project.name === currentNameHint)',
      'deps.projectRecords?.find((record) => record.id === projectId || record.name === currentName)',
      'projects.some((p) => draftName === p.name)',
      'loadedProjects.filter(project => project.name === name)',
    ].filter((line) => projectNameLookups('sample.ts', line).length !== 1)).toEqual([])
    expect(projectNameLookups('sample.ts', 'projectRecords.find((item) => item.id === projectId)')).toEqual([])
    expect(projectNameLookups('sample.ts', 'people.find((person) => person.name === name)')).toEqual([])
  })

  it('never looks a project up by its name over loaded records', () => {
    expect(sourceFilesUnder('src').flatMap((file) => projectNameLookups(file, readFileSync(file, 'utf8')))).toEqual([])
  })

  // A project id derived from its name (the old `projectIdForName`) is gone: new projects get a minted
  // id, and a name-derived id used to find an existing project (or its panel) would be a name lookup.
  it('never derives a project id from its name (L10N-1: new projects get a minted id)', () => {
    const users = sourceFilesUnder('src').filter((file) => /\bprojectIdForName\(/.test(readFileSync(file, 'utf8'))).sort()
    expect(users).toEqual([])
  })

  it('keeps reference-field pickers keyed by the schema references kind, not a per-kind option chain', () => {
    const renderers = readFileSync('src/components/useObjectFieldRenderers.tsx', 'utf8')

    expect(renderers).toMatch(/referenceSearches\.forKind\(\w*[rR]eferenceKind\)/)
    expect(renderers).not.toMatch(/field\.references\s*===\s*'/)
  })

  it('keeps gating counts off the display-only count helper', () => {
    const gating = ['src/app/listReferenceCounts.ts', 'src/app/listMetaBuilders.tsx'].map((file) => readFileSync(file, 'utf8')).join('\n')
    expect(gating).not.toMatch(/\bcountReadModelListRows\b/)
  })

  it('keeps SQLite stale-row cleanup on runtime read-model delete dispatch', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')
    const deleteMissingStart = markerIndex(source, 'function deleteMissingRows')
    const deleteByPathsEnd = markerIndex(source, 'function sourceHashFor')
    const cleanupSource = source.slice(deleteMissingStart, deleteByPathsEnd)
    const indexWorkspaceStart = markerIndex(source, 'indexWorkspace(_sessions')
    const indexWorkspaceDeltaStart = markerIndex(source, 'indexWorkspaceDelta(delta)')
    const rebuildCleanupSource = source.slice(indexWorkspaceStart, indexWorkspaceDeltaStart)

    expect(cleanupSource).toMatch(/\bdeleteReadModelRowsForIndexedKind\b/)
    expect(cleanupSource).toMatch(/\bindexedTableDescriptors\(\)/)
    expect(rebuildCleanupSource).toMatch(/\bindexedTableDescriptors\(\)/)
    expect(cleanupSource).not.toMatch(/\bdelete(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(cleanupSource).not.toMatch(/\bkind\s*===\s*'(task|note|project|person|transcript|document|paper)'/)
    expect(cleanupSource).not.toMatch(/\bresolvedKind\s*===\s*'(task|note|project|person|transcript|document|paper)'/)
    expect(cleanupSource).not.toMatch(/\.\.\.Object\.values\(objectSchemas\)\.map/)
    expect(rebuildCleanupSource).not.toMatch(/\bObject\.values\(objectSchemas\)/)
    expect(cleanupSource).not.toMatch(/\{ table: 'chats'/)
    expect(rebuildCleanupSource).not.toMatch(/\bdeleteMissingRows\(db,\s*'chats'/)
  })

  it('keeps SQLite object indexing on runtime read-model upsert dispatch', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')
    const indexerSource = readFileSync('src/services/readModel/indexer.ts', 'utf8')
    const indexObjectStart = markerIndex(source, 'function indexObjectRow')
    const indexChatStart = markerIndex(source, 'function indexChatRow')
    const indexChatEnd = markerIndex(source, 'function recordIndexedVault(')
    const objectIndexSource = source.slice(indexObjectStart, indexChatStart)
    const chatIndexSource = source.slice(indexChatStart, indexChatEnd)
    const predicateStart = markerIndex(indexerSource, 'export function isObjectReadModelKind')
    const predicateEnd = markerIndex(indexerSource, 'export function upsertReadModelRows')
    const predicateSource = indexerSource.slice(predicateStart, predicateEnd)

    expect(objectIndexSource).toMatch(/\bupsertReadModelRows\b/)
    expect(objectIndexSource).toMatch(/\bisObjectReadModelKind\(kind\)/)
    expect(objectIndexSource).toMatch(/\bindexedTableName\(kind\)/)
    expect(objectIndexSource).toMatch(/\bindexedTableSource\(kind\)/)
    expect(objectIndexSource).not.toMatch(/\bupsert(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(objectIndexSource).not.toMatch(/\bkind\s*===\s*'(task|note|project|person|transcript|document|paper)'/)
    expect(objectIndexSource).not.toMatch(/\['task', 'note', 'project', 'person', 'transcript', 'source', 'paper'\]/)
    expect(objectIndexSource).not.toMatch(/\bconst table = schema\.tableName\b/)
    expect(objectIndexSource).not.toMatch(/\bdescriptor\?\.table\b/)
    expect(objectIndexSource).not.toMatch(/\bdescriptor\?\.source\b/)
    expect(objectIndexSource).not.toMatch(/\bsource:\s*'vault-file'/)
    expect(chatIndexSource).toMatch(/\bindexedTableName\('chat'\)/)
    expect(chatIndexSource).toMatch(/\bindexedTableSource\('chat'\)/)
    expect(chatIndexSource).not.toMatch(/\bconst table = 'chats'/)
    expect(chatIndexSource).not.toMatch(/\bdescriptor\?\.table\b/)
    expect(chatIndexSource).not.toMatch(/\bdescriptor\?\.source\b/)
    expect(chatIndexSource).not.toMatch(/\bsource:\s*'chat-file'/)
    expect(predicateSource).toMatch(/\breadModelConfigForKind\b/)
    expect(predicateSource).not.toMatch(/\bkind\s*===\s*'(task|note|project|person|transcript|document|paper)'/)
    expect(predicateSource).not.toMatch(/\['task', 'note', 'project', 'person', 'transcript', 'source', 'paper'\]/)
  })

  it('keeps read-model writes on generic runtime dispatch helpers', () => {
    const source = readFileSync('src/services/readModel/indexer.ts', 'utf8')
    const barrelSource = readFileSync('src/services/readModel/index.ts', 'utf8')

    expect(source).toMatch(/\bexport function upsertReadModelRows\b/)
    expect(source).toMatch(/\bexport function deleteReadModelRows\b/)
    expect(source).not.toMatch(/\bfunction upsert(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(source).not.toMatch(/\bfunction delete(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(barrelSource).not.toMatch(/\bupsert(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(barrelSource).not.toMatch(/\bdelete(Task|Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
  })

  it('derives every kind\'s list SQL and rows from the config-driven builder', () => {
    const source = readFileSync('src/services/readModel/queries.ts', 'utf8')
    const functionStart = markerIndex(source, 'function listSqlForKind')
    const functionEnd = markerIndex(source, 'function isListQueryName')
    const functionSource = source.slice(functionStart, functionEnd)

    expect(functionSource).toMatch(/\bgenericListSql\(db, input\)/)
    expect(functionSource).not.toMatch(/\bswitch\s*\(input\.kind\)/)
    expect(functionSource).not.toMatch(/\bcase '(task|note|project|person|transcript|document|paper|chat)'/)
    // No per-kind list SQL builders or row mappers: kinds declare config (config.ts)
    // and, where real custom SQL is needed, named extensions (listSqlExtensions.ts).
    const readModelSources = ['queries.ts', 'listSql.ts', 'listSqlExtensions.ts'].map((file) => readFileSync(`src/services/readModel/${file}`, 'utf8')).join('\n')
    expect(readModelSources).not.toMatch(/\bfunction [a-z]+(ListSql|Where|Order|ListRowFromSql)\(/)
    expect(readModelSources).not.toMatch(/\bconst (listSqlBuilders|listRowMappers)\b/)
  })

  it('keeps read-model list row execution on the generic query helper', () => {
    const source = readFileSync('src/services/readModel/queries.ts', 'utf8')
    const queryFunctionStart = markerIndex(source, 'export function queryListRows')
    const filterOptionsStart = markerIndex(source, 'export function queryListFilterOptions')
    const queryFunctionSource = source.slice(queryFunctionStart, filterOptionsStart)

    expect(queryFunctionSource).toMatch(/\bqueryListRowsFromDb\(source, input\)/)
    expect(queryFunctionSource).toMatch(/\bgenericListRows\(db, input\.kind, raws\)/)
    expect(queryFunctionSource).toMatch(/\blistSqlForKind\(db, input/)
    expect(queryFunctionSource).not.toMatch(/\bquery(Task|Note|Project|Person|Transcript|Source|Paper|Chat)ListRowsFromDb\b/)
    expect(source).not.toMatch(/\bfunction query(Task|Note|Project|Person|Transcript|Source|Paper|Chat)ListRowsFromDb\b/)
    expect(source).not.toMatch(/\bconst listQueryHandlers\b/)
    expect(source).not.toMatch(/\bemptyTaskListResult\b/)
  })

  it('keeps read-model filter option selection on runtime dispatch helpers', () => {
    const source = readFileSync('src/services/readModel/queries.ts', 'utf8')
    const mapStart = markerIndex(source, 'const listFilterOptionsHandlers')
    const functionStart = markerIndex(source, 'export function queryListFilterOptions')
    const functionEnd = markerIndex(source, 'function queryTaskFilterOptionsFromDb')
    const mapAndFunctionSource = source.slice(mapStart, functionEnd)
    const functionSource = source.slice(functionStart, functionEnd)

    expect(mapAndFunctionSource).toMatch(/\bconst listFilterOptionsHandlers\b/)
    expect(functionSource).toMatch(/\blistFilterOptionsHandlers\[input\.kind\]/)
    expect(functionSource).not.toMatch(/\binput\.kind\s*===\s*'task'/)
    expect(functionSource).not.toMatch(/\bswitch\s*\(input\.kind\)/)
  })

  it('keeps app object read-model row shims on the object query adapter helper', () => {
    const files = [
      'src/app/taskReadModelRows.ts',
      'src/app/noteReadModelRows.ts',
      'src/app/projectReadModelRows.ts',
      'src/app/personReadModelRows.ts',
      'src/app/transcriptReadModelRows.ts',
      'src/app/paperReadModelRows.ts',
      'src/app/sourceReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const sharedSource = readFileSync('src/app/readModelListRows.ts', 'utf8')

    for (const file of files) {
      const fileSource = readFileSync(file, 'utf8')
      const exports = Array.from(fileSource.matchAll(/^export function (\w+)/gm)).map((match) => at(match, 1))
      expect(exports).toHaveLength(1)
      expect(exports.every((name) => /^query\w+ReadModelRows$/.test(name))).toBe(true)
      expect(exports).not.toContain('hasTaskReadModelRows')
    }
    expect(source).toMatch(/\bqueryObjectReadModelListRows\b/)
    expect(sharedSource).toMatch(/\bobjectListReadModelFilterFields\b/)
    expect(sharedSource).toMatch(/\bobjectListReadModelSortField\b/)
    expect(sharedSource).toMatch(/\bobjectListFiltersForReadModel\b/)
    expect(sharedSource).toMatch(/\bqueryObjectReadModelListRows\b/)
    expect(sharedSource).toMatch(/\bqueryConfiguredReadModelListRows\b/)
    expect(sharedSource).toMatch(/\bconfiguredObjectListReadModelFilters\b/)
    expect(sharedSource).toMatch(/\bconfiguredObjectListReadModelSort\b/)
    expect(source).not.toMatch(/\bqueryConfiguredReadModelListRows\b/)
    expect(source).not.toMatch(/\bconfiguredObjectListReadModelFilters\b/)
    expect(source).not.toMatch(/\bconfiguredObjectListReadModelSort\b/)
    expect(source).not.toMatch(/\bobjectListReadModelFilterFields\b/)
    expect(source).not.toMatch(/\bobjectListReadModelSortField\b/)
    expect(source).not.toMatch(/\bobjectListFiltersForReadModel\b/)
    expect(source).not.toMatch(/\bqueryReadModelListRows\b/)
    expect(source).not.toMatch(/sort:\s*\[\{\s*field:/)
    expect(source).not.toMatch(/return\s+sort\s*===/)
    expect(source).not.toMatch(/\barchive:\s*filters\.archive\b/)
    expect(source).not.toMatch(/\bprojectId:\s*filters\.projectId\b/)
    expect(source).not.toMatch(/\bhierarchicalProjectListRows\b/)
    expect(source).not.toMatch(/\btranscriptReferenceIdFromReadModel\b/)
    expect(source).not.toMatch(/\bobjectRepository\b/)
    expect(source).not.toMatch(/\bsearch(All|Tasks|Notes|Projects|People|Transcripts|Sources|Pages)\s*\(/)
  })

  it('keeps app read-model existence checks on the shared helper', () => {
    const taskSource = readFileSync('src/app/taskReadModelRows.ts', 'utf8')
    const chatSource = readFileSync('src/app/chatReadModelRows.ts', 'utf8')
    const compositesSource = readFileSync('src/app/makeAppShellComposites.ts', 'utf8')

    // Multi-vault M2: the main-list existence check queries the merged list index when several vaults are mounted.
    expect(compositesSource).toMatch(/\bhasReadModelRows\(i\.sessionView,\s*objectKind,\s*\{\s*today:\s*i\.taskListToday\s*\}/)
    expect(compositesSource).toMatch(/\bhasReadModelRows\(i\.readModelView,\s*'chat'\)/)
    expect(taskSource).not.toMatch(/\bhasTaskReadModelRows\b/)
    expect(chatSource).not.toMatch(/\bhasChatReadModelRows\b/)
    expect(chatSource).toMatch(/\bchatReadModelQueryFilters\b/)
    expect(chatSource).toMatch(/\bchatReadModelListSort\b/)
    expect(chatSource).toMatch(/\bchatReadModelDefaultLimit\b/)
    expect(taskSource).not.toMatch(/\bqueryTaskReadModelRows\(readModel,\s*\{\s*today,\s*limit:\s*1\s*\}\)\.rows\.length/)
    expect(chatSource).not.toMatch(/\bqueryChatReadModelRows\(readModel,[\s\S]*limit:\s*1[\s\S]*\)\.rows\.length/)
    expect(chatSource).not.toMatch(/archive:\s*'active'/)
    expect(chatSource).not.toMatch(/archive:\s*'withArchived'/)
    expect(chatSource).not.toMatch(/CHAT_REFERENCE_READ_MODEL_LIMIT/)
    expect(chatSource).not.toMatch(/field:\s*'updatedAt',\s*direction:\s*'desc'/)
  })

  it('keeps app object read-model row shims out of record hydration', () => {
    const files = [
      'src/app/taskReadModelRows.ts',
      'src/app/noteReadModelRows.ts',
      'src/app/projectReadModelRows.ts',
      'src/app/personReadModelRows.ts',
      'src/app/transcriptReadModelRows.ts',
      'src/app/paperReadModelRows.ts',
      'src/app/sourceReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(source).toMatch(/\bqueryObjectReadModelListRows\b/)
    expect(source).not.toMatch(/\bobjectRecordFromConfiguredReadModelRow\b/)
    expect(readFileSync('src/app/readModelListRows.ts', 'utf8')).toMatch(/\bfunction objectRecordFromReadModelRow\b/)
    expect(source).not.toMatch(/\bobjectRecordBaseFromReadModelRow\b/)
    expect(source).not.toMatch(/\brelatedRecordIdsFromReadModelRows\b/)
    expect(source).not.toMatch(/\bscalarFields:\s*\[/)
    expect(source).not.toMatch(/\brelatedFields:\s*\[/)
    expect(source).not.toMatch(/\bemptyStringToUndefinedFields:\s*\[/)
    expect(source).not.toMatch(/\bdefaults:\s*\{/)
    expect(source).not.toMatch(/\boverrides:\s*\(/)
    expect(source).not.toMatch(/\bid:\s*row\.id\b/)
    expect(source).not.toMatch(/\bcreatedAt:\s*row\.createdAt\b/)
    expect(source).not.toMatch(/\bupdatedAt:\s*row\.updatedAt\b/)
    expect(source).not.toMatch(/\bpinned:\s*row\.pinned\b/)
    expect(source).not.toMatch(/\barchived:\s*row\.archived\b/)
    expect(source).not.toMatch(/\.map\(\([^)]*\)\s*=>\s*[^)]*\.id\)/)
    expect(readFileSync('src/app/readModelListRows.ts', 'utf8')).toMatch(/\bfunction objectRecordFromReadModelRow\b/)
  })

  it('hydrates object panel fallback records through the configured kind helper', () => {
    const panelHydrationImports = [
      ['src/components/TaskObjectPanel.tsx', 'taskRecordFromReadModelRow'],
      ['src/components/NoteObjectPanel.tsx', 'noteRecordFromReadModelRow'],
      ['src/components/ProjectObjectPanel.tsx', 'projectRecordFromReadModelRow'],
      ['src/components/TranscriptObjectPanel.tsx', 'transcriptRecordFromReadModelRow'],
      ['src/components/PaperObjectPanel.tsx', 'paperRecordFromReadModelRow'],
      ['src/components/SourceObjectPanel.tsx', 'sourceRecordFromReadModelRow'],
    ] as const
    for (const [file, hydrator] of panelHydrationImports) {
      const source = readFileSync(file, 'utf8')
      // Schema object panels hydrate through the shared useSchemaObjectPanel scaffold.
      expect(source).toMatch(/\b(objectRecordForIdFromReadModel|useSchemaObjectPanel)\b/)
      expect(source).not.toMatch(new RegExp(`\\bimport \\{[^}]*${hydrator}[^}]*\\}`))
      expect(source).not.toMatch(new RegExp(`\\btoRecord:\\s*${hydrator}\\b`))
    }
    expect(readFileSync('src/app/readModelListRows.ts', 'utf8')).toMatch(/\bobjectRecordFromConfiguredReadModelRow\(input\.kind,/)
    const scaffoldSource = readFileSync('src/components/useSchemaObjectPanel.ts', 'utf8')
    expect(scaffoldSource).toMatch(/\bobjectRecordForIdFromReadModel\(readModel,/)
    expect(scaffoldSource).toMatch(/\buseLazyWorkspaceObject<ObjectKindRecordMap\[K\]>\(objectRepository, kind, objectId, \{ enabled: persisted \}\)/)
  })

  it('keeps app model related-row hydration on the configured kind helper', () => {
    const relatedRowHydrationSource = [
      'src/app/taskPanelModel.ts',
      'src/app/projectPanelModel.ts',
      'src/app/personPanelModel.ts',
      'src/app/sourcePanelModel.ts',
      'src/app/paperPanelModel.ts',
      'src/app/transcriptPanelModel.ts',
      'src/app/taskListPanelModel.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/AppShellInner.tsx',
      'src/components/TranscriptObjectPanel.tsx',
    ].map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(relatedRowHydrationSource).toMatch(/\bobjectRecordsFromConfiguredReadModelRows\b/)
    expect(relatedRowHydrationSource).not.toMatch(/\.map\((task|note|project|person|transcript|paper|document)RecordFromReadModelRow\)/)
    expect(relatedRowHydrationSource).not.toMatch(/\breadModelRecordsFromRows\b/)
  })

  it('keeps app read-model row adapter tests on shared query mock helpers', () => {
    const files = [
      'src/app/taskReadModelRows.test.ts',
      'src/app/noteReadModelRows.test.ts',
      'src/app/projectReadModelRows.test.ts',
      'src/app/personReadModelRows.test.ts',
      'src/app/transcriptReadModelRows.test.ts',
      'src/app/paperReadModelRows.test.ts',
      'src/app/sourceReadModelRows.test.ts',
      'src/app/chatReadModelRows.test.ts',
      'src/app/readModelListRows.test.ts',
      'src/app/readModelGlobalSearchRows.test.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(existsSync('src/test/readModelTestUtils.ts')).toBe(true)
    expect(source).toMatch(/\breadModelQueryListRowsSpy\b/)
    expect(source).toMatch(/\breadModelQuerySource\b/)
    expect(source).not.toMatch(/vi\.fn\(\(input: ListQueryInput/)
    expect(source).not.toMatch(/rows:\s*\[\],\s*\n\s*totalCount:\s*0,\s*\n\s*page:\s*input\.page/)
    expect(source).not.toMatch(/queryListRows:\s*queryListRows as unknown as PoutineIndex\['queryListRows'\]/)
  })

  it('keeps app list/search tests on shared read-model query mock helpers', () => {
    const files = [
      'src/app/useDerivedFilteredLists.test.tsx',
      'src/tests/app-shell.test.tsx',
      'src/app/localIntegrity.test.ts',
      'src/app/localIntegrityIndexRows.test.ts',
      'src/app/taskListPanelModel.test.ts',
      'src/app/listMetaBuilders.test.tsx',
    ]
    const sourceByFile = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]))
    const source = [...sourceByFile.values()].join('\n')

    expect(source).toMatch(/\breadModelQueryListRowsSpy\b/)
    expect(source).toMatch(/\breadModelListResult\b/)
    for (const testSource of sourceByFile.values()) {
      expect(testSource).not.toMatch(/queryListRows:\s*vi\.fn\(/)
      expect(testSource).not.toMatch(/\bconst queryListRows = vi\.fn\(/)
    }
    expect(source).not.toMatch(/rows:\s*\[\],\s*\n\s*totalCount:\s*\d+,\s*\n\s*page:\s*(input\.page|\{ limit: \d+, offset: \d+ \})/)
    expect(source).not.toMatch(/ListQueryResult<ReadModelListRow/)
  })

  it('keeps the shared app test harness off legacy broad-search mocks', () => {
    // The app tests read the device index (src/test/deviceIndexTestService.ts): the index module is never mocked.
    const source = readFileSync('src/test/appTestUtils.tsx', 'utf8')
    expect(source).not.toMatch(/vi\.mock\('\.\.\/services\/sqliteIndex'/)
    const sqliteMockSource = source
    expect(sqliteMockSource).not.toMatch(/\bqueryGlobalSearchRows\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bqueryListRows\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bqueryListFilterOptions\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bconst\s+chatRows\b/)
    expect(sqliteMockSource).not.toMatch(/\bconst\s+objectRows\b/)
    expect(sqliteMockSource).not.toMatch(/\bsearchAll\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bsearchTasks\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bsearchNotes\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bsearchProjects\s*:/)
    expect(sqliteMockSource).not.toMatch(/\bsearchTranscripts\s*:/)
  })

  it('keeps app-level list/search tests off legacy broad-search mocks', () => {
    const files = [
      'src/app/useDerivedFilteredLists.test.tsx',
      'src/tests/app-shell.test.tsx',
      'src/app/workspaceQueryTools.test.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(source).toMatch(/\bqueryGlobalSearchRows\b/)
    expect(source).toMatch(/\bqueryListRows\b/)
    expect(source).toMatch(/\breadModelQueryListRowsSpy\b/)
    expect(source).toMatch(/\breadModelListResult\b/)
    expect(source).not.toMatch(/\bsearchAll\s*:/)
    expect(source).not.toMatch(/\bsearchTasks\s*:/)
    expect(source).not.toMatch(/\bsearchNotes\s*:/)
    expect(source).not.toMatch(/\bsearchProjects\s*:/)
    expect(source).not.toMatch(/\bsearchTranscripts\s*:/)
    expect(source).not.toMatch(/\bconst\s+searchAll\b/)
    expect(source).not.toMatch(/\bconst queryListRows = vi\.fn\(/)
    expect(source).not.toMatch(/queryListRows:\s*vi\.fn\(/)
    expect(source).not.toMatch(/ListQueryResult<ReadModelListRow/)
  })

  it('keeps slash reference resolution on read-model list queries', () => {
    const source = readFileSync('src/app/slashReferenceResolver.ts', 'utf8')

    // A slash command is a choosing moment (KIND-3): the one chooser, never a first search row.
    expect(source).toMatch(/\bchooseReferenceOverView\b/)
    expect(source).not.toMatch(/\bqueryReadModelListRows\b/)
    expect(source).not.toMatch(/\.search\s*\(/)
    expect(source).not.toMatch(/\bqueryTaskReadModelRows\b/)
    expect(source).not.toMatch(/\bsearchTasks\s*\(/)
  })

  it('keeps shared list preview count metadata on object-list config', () => {
    const listMetaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const rendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')
    const configSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(configSource).toMatch(/\bobjectListCountMetaConfigs\b/)
    expect(configSource).toMatch(/\bobjectListCountMetaEntriesForKind\b/)
    expect(configSource).toMatch(/\bobjectListCountLabelsForKind\b/)
    expect(configSource).toMatch(/\bobjectListPersonPreviewMetaEntries\b/)
    expect(configSource).toMatch(/\bobjectListProjectCountLabels\b/)
    expect(configSource).toMatch(/\bobjectListProjectPreviewMetaEntries\b/)
    expect(configSource).toMatch(/\bobjectListPersonCountMetaEntries\b/)
    expect(configSource).toMatch(/\bobjectListProjectCountMetaEntries\b/)
    expect(configSource).toMatch(/\bobjectListPaperCountMetaEntries\b/)
    expect(configSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListPersonPreviewMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListPersonCountLabels\b/)
    expect(listMetaSource).toMatch(/\bobjectListProjectPreviewMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListProjectCountLabels\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListPersonCountMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListProjectCountMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListPaperCountMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListCountMetaEntriesForKind\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListCountLabelsForKind\b/)
    expect(listMetaSource).toMatch(/\bconfiguredCountMetaItems\b/)
    expect(rendererSource).toMatch(/\bfunction configuredCountMetaItem\b/)
    expect(rendererSource).toMatch(/\bcountMetaItemWhenPresent\b/)
    expect(rendererSource).toMatch(/\bobjectListMetaIconRenderers\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListCountMetaConfigs\b/)
    expect(listMetaSource).not.toMatch(/objectListCountMetaConfigs\[kind\]/)
    expect(listMetaSource).not.toMatch(/\bfunction configuredCountMetaItem\b/)
    expect(listMetaSource).not.toMatch(/\bcountMetaItemWhenPresent\b/)
    expect(listMetaSource).not.toMatch(/\bfunction configuredCountLabelsForKind\b/)
    expect(listMetaSource).not.toMatch(/\bcountLabel\(/)
    expect(listMetaSource).not.toMatch(/countMetaItemWhenPresent\('tasks'/)
    expect(listMetaSource).not.toMatch(/countMetaItemWhenPresent\('projects'/)
    expect(listMetaSource).not.toMatch(/countMetaItemWhenPresent\('subtasks'/)
    expect(listMetaSource).not.toMatch(/countMetaItemWhenPresent\('subprojects'/)
    expect(listMetaSource).not.toMatch(/countMetaItemWhenPresent\('transcripts'/)
  })

  it('keeps list preview text separators behind object-list config helpers', () => {
    const listMetaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const configSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')
    const listMetaJoinSource = listMetaSource.slice(0, markerIndex(listMetaSource, 'export function makeListMetaHelpers'))

    expect(configSource).toMatch(/\bobjectListMetaTextConfig\b/)
    expect(configSource).toMatch(/\bjoinObjectListMetaText\b/)
    expect(configSource).toMatch(/\bjoinObjectListNameText\b/)
    expect(listMetaJoinSource).not.toMatch(/\bjoinObjectListMetaText\b/)
    expect(listMetaJoinSource).not.toMatch(/\.join\(' · '\)/)
    expect(listMetaJoinSource).not.toMatch(/\.join\(', '\)/)
  })

  it('keeps hidden-preview filtering behind shared list meta helpers', () => {
    const listMetaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const listBodiesSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')
    const projectMetaStart = markerIndex(listMetaSource, 'export function projectListMetaItems')
    const personItemsStart = markerIndex(listMetaSource, 'export function personListRowMetaItems')
    const projectItemsStart = markerIndex(listMetaSource, 'export function projectListMetaItems')
    const projectRowMetaStart = markerIndex(listMetaSource, 'export function projectListRowMeta')
    const transcriptItemsStart = markerIndex(listMetaSource, 'export function transcriptListRowMetaItems')
    const paperItemsStart = markerIndex(listMetaSource, 'export function paperListRowMetaItems')
    const documentItemsStart = markerIndex(listMetaSource, 'export function sourceListRowMetaItems')
    const projectMetaSource = listMetaSource.slice(projectMetaStart, personItemsStart)
    const projectItemsSource = listMetaSource.slice(projectItemsStart, projectRowMetaStart)
    const projectRowMetaSource = listMetaSource.slice(projectRowMetaStart, transcriptItemsStart)
    const transcriptItemsSource = listMetaSource.slice(transcriptItemsStart, paperItemsStart)
    const paperItemsSource = listMetaSource.slice(paperItemsStart, documentItemsStart)
    const noteItemsStart = markerIndex(listMetaSource, 'export function noteListRowMetaItems')
    const deleteDepsStart = markerIndex(listMetaSource, 'export function makeListMetaHelpers')
    const noteItemsSource = listMetaSource.slice(noteItemsStart, deleteDepsStart)
    expect(listConfigSource).toMatch(/\bfunction visiblePreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction visiblePreviewRecords\b/)
    expect(listConfigSource).toMatch(/\bfunction personPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction personPreviewRecords\b/)
    expect(listConfigSource).toMatch(/\bfunction personPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewLabels\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListRelatedTextMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectRelatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListTaskRelatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bfunction isHiddenPreviewReference\b/)
    expect(listConfigSource).toMatch(/\bfunction isVisiblePreviewReference\b/)
    expect(listConfigSource).toMatch(/\bfunction projectMemberPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction projectMemberPreviewRecords\b/)
    expect(listConfigSource).toMatch(/\bfunction projectMemberPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewLabels\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListPersonRolePreviewResolvedMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListParticipantPreviewResolvedMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListProjectMemberPreviewResolvedMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListPersonRolePreviewMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListParticipantPreviewMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListProjectMemberPreviewMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bpersonPreviewRecords\b/)
    expect(listMetaSource).not.toMatch(/\bpersonPreviewIds\b/)
    expect(listMetaSource).not.toMatch(/\bpersonPreviewNames\b/)
    expect(listMetaSource).not.toMatch(/\bprojectMemberPreviewIds\b/)
    expect(listMetaSource).not.toMatch(/\bprojectMemberPreviewNames\b/)
    expect(listMetaSource).not.toMatch(/\bprojectMemberPreviewRecords\b/)
    expect(listMetaSource).not.toMatch(/\.previewPersonNames\(/)
    expect(listMetaSource).not.toMatch(/\.previewPersonRefs\(/)
    expect(listMetaSource).not.toMatch(/\bfunction visiblePreviewRecordNames\b/)
    expect(listMetaSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListDocumentPreviewTextMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bfunction relatedTextMetaItem\b/)
    expect(listMetaSource).not.toMatch(/\bfunction localDateTextMetaItem\b/)
    expect(listMetaSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bobjectListDatePreviewTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptPreviewMetaLabels\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptPreviewTextMetaEntries\b/)
    expect(listMetaSource).toMatch(/\bobjectListTranscriptPreviewTextMetaEntries\b/)
    expect(listMetaSource).not.toMatch(/\bfunction participantReferenceMetaItems\b/)
    expect(listMetaSource).not.toMatch(/\bfunction projectMemberReferenceMetaItems\b/)
    expect(projectMetaSource).not.toMatch(/visiblePreviewIds\(project\?\.members/)
    expect(projectItemsSource).not.toMatch(/visiblePreviewIds\(project\?\.members/)
    expect(projectRowMetaSource).not.toMatch(/visiblePreviewRecords\(row\.members/)
    expect(projectRowMetaSource).not.toMatch(/\.map\(\(member\)\s*=>\s*member\.name\)/)
    expect(transcriptItemsSource).not.toMatch(/visiblePreviewRecords\(row\.participants/)
    expect(transcriptItemsSource).not.toMatch(/visiblePreviewIds\(record\.participants/)
    expect(transcriptItemsSource).not.toMatch(/\bobjectListOptionalDatePreviewTextMetaEntry\b/)
    expect(transcriptItemsSource).not.toMatch(/\btranscriptDurationMetaItem\b/)
    expect(paperItemsSource).not.toMatch(/visiblePreviewRecords\(row\.participants/)
    expect(paperItemsSource).not.toMatch(/hidden:\s*!isVisiblePreviewReference/)
    expect(paperItemsSource).not.toMatch(/formatLocalDate\(/)
    expect(paperItemsSource).not.toMatch(/\bobjectListProjectRelatedTextMetaEntry\b/)
    expect(paperItemsSource).not.toMatch(/\bobjectListTaskRelatedTextMetaEntry\b/)
    expect(paperItemsSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(transcriptItemsSource).not.toMatch(/transcriptDurationLabel\(/)
    expect(listMetaSource).not.toMatch(/\btranscriptDurationLabel\b/)
    expect(noteItemsSource).not.toMatch(/hidden:\s*!isVisiblePreviewReference/)
    expect(noteItemsSource).not.toMatch(/formatLocalDate\(/)
    expect(noteItemsSource).toMatch(/\bobjectListNotePreviewTextMetaEntries\b/)
    expect(noteItemsSource).not.toMatch(/\bobjectListNoteTaskTextMetaEntry\b/)
    expect(noteItemsSource).not.toMatch(/\bobjectListUpdatedDateTextMetaEntry\b/)
    expect(listMetaSource).not.toMatch(/\bisHiddenPreviewReference\(options\.hiddenPreviewContext/)
    expect(listMetaSource).not.toMatch(/\bformatLocalDate\b/)
    expect(listBodiesSource).toMatch(/\bvisiblePreviewIds\b/)
    expect(listMetaSource).not.toMatch(/\bexport function isHiddenPreviewReference\b/)
    expect(listMetaSource).not.toMatch(/\bexport function isVisiblePreviewReference\b/)
    expect(listMetaSource).not.toMatch(/\bexport function visiblePreviewIds\b/)
    expect(listMetaSource).not.toMatch(/\bexport function visiblePreviewRecords\b/)
    expect(listMetaSource).not.toMatch(/visiblePreviewIds\([^,]+,\s*options\.hiddenPreviewContext,\s*'person'/)
    expect(listMetaSource).not.toMatch(/visiblePreviewRecords\([^,]+,\s*options\.hiddenPreviewContext,\s*'person'/)
    expect(listMetaSource).not.toMatch(/visiblePreviewNames\([^,]+,\s*options\.hiddenPreviewContext,\s*'person'/)
    expect(listMetaSource).not.toMatch(/\bfunction projectMemberPreviewIds\b/)
    expect(listMetaSource).not.toMatch(/\bfunction projectMemberPreviewRecords\b/)
    expect(listMetaSource).not.toMatch(/\bfunction projectMemberPreviewNames\b/)
    expect(listBodiesSource).not.toMatch(/!isHiddenPreviewReference|isHiddenPreviewReference\(overrides\.hiddenPreviewContext|isHiddenPreviewReference\(hiddenPreviewContext/)
  })

  it('keeps object-kind people-array labels derived from schema fields', () => {
    const resolvedConfigSource = readFileSync('src/domain/objectKindResolvedConfig.ts', 'utf8')
    const peopleConfigSource = readFileSync('src/domain/objectKindPeopleConfig.ts', 'utf8')
    const peopleArrayFieldModelSource = readFileSync('src/components/peopleArrayFieldModel.ts', 'utf8')

    expect(existsSync('src/domain/objectKindUiBindings.ts')).toBe(false)
    expect(peopleConfigSource).toMatch(/\bresolvePeopleFieldConfig\b/)
    expect(peopleConfigSource).toMatch(/\bobjectKindPeopleFields\b/)
    expect(peopleConfigSource).toMatch(/\bobjectKindPeopleReferenceField\b/)
    expect(peopleConfigSource).toMatch(/\bresolvePeopleFieldUiConfigs\b/)
    expect(peopleConfigSource).toMatch(/\bobjectKindPeopleReferenceFields\b/)
    expect(peopleConfigSource).toMatch(/\bpeopleFieldUiByKind\b/)
    expect(resolvedConfigSource).toMatch(/\bobjectKindPeopleFields\(kind\)/)
    expect(peopleArrayFieldModelSource).toMatch(/\bobjectKindPeopleFields\(kind\)/)
    expect(peopleArrayFieldModelSource).not.toMatch(/from ['"].*objectKindRegistry['"]/)
    expect(resolvedConfigSource).not.toMatch(/\bexport (type )?PeopleFieldConfig\b/)
    expect(resolvedConfigSource).not.toMatch(/\bexport (type )?ResolvedPeopleFieldConfig\b/)
    expect(resolvedConfigSource).not.toMatch(/\bexport function resolvePeopleFieldConfig\b/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectKindPeopleReferenceField\b/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectKindPeopleReferenceFields\b/)
    expect(peopleConfigSource).not.toMatch(/\bnoun\?:/)
  })

  it('keeps object-kind panel component dispatch from repeating schema-owned kind facts', () => {
    const resolvedConfigSource = readFileSync('src/domain/objectKindResolvedConfig.ts', 'utf8')
    const identitySource = readFileSync('src/platform/objectPanelIdentity.ts', 'utf8')
    const panelComponentSource = readFileSync('src/app/kindPanels.generated.ts', 'utf8')
    const workspacePanelOutletSource = readFileSync('src/components/WorkspacePanelOutlet.tsx', 'utf8')

    expect(existsSync('src/app/workspacePanelModel.ts')).toBe(false)
    expect(existsSync('src/domain/objectKindRegistry.ts')).toBe(false)
    expect(existsSync('src/domain/objectKindUiBindings.ts')).toBe(false)
    expect(existsSync('src/domain/objectKindUiConfig.ts')).toBe(false)
    expect(resolvedConfigSource).toMatch(/\bResolvedObjectKindConfig\b/)
    expect(resolvedConfigSource).not.toMatch(/\bOBJECT_KIND_REGISTRY\b/)
    expect(resolvedConfigSource).not.toMatch(/\bObjectKindRegistry\b/)
    expect(resolvedConfigSource).toMatch(/\bObjectKindRecordMap\b/)
    expect(identitySource).toMatch(/\bobjectPanelObjectId\b/)
    expect(identitySource).toMatch(/\bobjectPanelIdKey\b/)
    expect(panelComponentSource).toMatch(/\bobjectKindPanelComponent\b/)
    expect(panelComponentSource).toMatch(/\bkindPanels\[kind\]/)
    expect(workspacePanelOutletSource).toMatch(/\bobjectKindPanelComponent\(panel\.type\)/)
    expect(workspacePanelOutletSource).not.toMatch(/from ['"].*objectKindRegistry['"]/)
    expect(workspacePanelOutletSource).not.toMatch(/\bobjectKindConfig\(panel\.type\)/)
    expect(resolvedConfigSource).not.toMatch(/\bpanelComponent\b/)
    expect(resolvedConfigSource).toMatch(/\bpeopleFields:\s*objectKindPeopleFields\(kind\)/)
    expect(resolvedConfigSource).not.toMatch(/\bpeopleFieldUi\b/)
    expect(resolvedConfigSource).not.toMatch(/\bconst \{ peopleFieldUi = \[\], \.\.\.config \} = binding\b/)
    expect(resolvedConfigSource).not.toMatch(/from ['"]\.\/objectPanelIdentity['"]/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectPanelObjectId\b/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectPanelIdKey\b/)
    expect(resolvedConfigSource).not.toMatch(/\bexport \{[^}]*objectPanel/)
    expect(resolvedConfigSource).not.toMatch(/\bexport \{ isObjectKind \}/)
    expect(panelComponentSource).not.toMatch(/from ['"].*objectKindRegistry['"]/)
    expect(panelComponentSource.match(/\b[A-Z][A-Za-z]+ObjectPanel\b/g) ?? []).toContain('TaskObjectPanel')
  })

  it('keeps derivable related-section arrays out of object-kind UI shims', () => {
    const resolvedConfigSource = readFileSync('src/domain/objectKindResolvedConfig.ts', 'utf8')
    const relatedSource = readFileSync('src/domain/objectKindRelatedSections.ts', 'utf8')
    const componentSources = [
      'src/components/SourceObjectPanel.tsx',
      'src/components/PaperObjectPanel.tsx',
      'src/components/PersonObjectPanel.tsx',
      'src/components/ProjectObjectPanel.tsx',
      'src/components/TaskObjectPanel.tsx',
      'src/components/TranscriptObjectPanel.tsx',
    ].map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(resolvedConfigSource).toMatch(/\bobjectKindRelatedSections\(kind\)/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectPanelDefinition\(kind\)\.panel\.relatedSections\b/)
    expect(relatedSource).toMatch(/\bobjectPanelDefinition\(kind\)\.panel\.relatedSections\b/)
    expect(relatedSource).toMatch(/\bobjectKindRelatedSection\(section\.objectType/)
    // Project and task sections come from the kind files (A6): no local override arrays.
    expect(relatedSource.match(/\bproject:\s*\[/g) ?? []).toHaveLength(0)
    expect(relatedSource.match(/\btask:\s*\[/g) ?? []).toHaveLength(0)
    expect(existsSync('src/domain/objectKindUiBindings.ts')).toBe(false)
    expect(componentSources).toMatch(/\bobjectKindRelatedSections\('[a-z]+'\)/)
    expect(componentSources).not.toMatch(/\bobjectKindConfig\('[a-z]+'\)\.relatedSections\b/)
    expect(componentSources).not.toMatch(/\bobjectKindUiRegistry\.[a-z]+\.relatedSections\b/)
  })

  it('keeps derivable display titles out of object-kind UI shims', () => {
    const resolvedConfigSource = readFileSync('src/domain/objectKindResolvedConfig.ts', 'utf8')
    const displayTitleSource = readFileSync('src/domain/objectKindDisplayTitles.ts', 'utf8')

    expect(existsSync('src/domain/objectKindUiBindings.ts')).toBe(false)
    expect(displayTitleSource).toMatch(/\bobjectKindDisplayTitle\b/)
    // KIND-2/UI-2: display titles come from the one title owner, no per-kind overrides.
    expect(displayTitleSource).toMatch(/\bobjectReferenceTitle\(kind, record\)/)
    expect(displayTitleSource).not.toMatch(/\bdisplayTitleOverrides\b/)
    expect(resolvedConfigSource).toMatch(/\bdisplayTitle:\s*objectKindDisplayTitle\(kind\)/)
    expect(resolvedConfigSource).not.toMatch(/\bschemaDisplayTitle\b/)
    expect(resolvedConfigSource).not.toMatch(/\bobjectKindSchemaConfig\(kind\)\.displayField\b/)
    expect(displayTitleSource).not.toMatch(/\bobjectKindUiBindings\b/)
  })

  it('keeps related-section config lookup keyed by related kind instead of registry position', () => {
    const sources = [
      'src/app/projectPanelModel.ts',
      'src/app/taskPanelModel.ts',
      'src/app/sourcePanelModel.ts',
      'src/app/paperPanelModel.ts',
      'src/components/TranscriptObjectPanel.tsx',
    ].map((file) => readFileSync(file, 'utf8')).join('\n')
    const helperSource = readFileSync('src/app/relatedObjectSectionModels.ts', 'utf8')

    expect(helperSource).toMatch(/\brelatedSectionConfigFor\b/)
    expect(sources).toMatch(/\brelatedSectionConfigFor\b/)
    expect(sources).not.toMatch(/\bconfigIndex\b/)
    expect(sources).not.toMatch(/\bconfigs\[[0-9]+\]/)
    expect(sources).not.toMatch(/\brelatedSections\[[0-9]+\]/)
  })

  it('keeps related-section type ownership on object-kind config instead of UI registry aliases', () => {
    const files = [
      'src/app/taskPanelModel.ts',
      'src/app/projectPanelModel.ts',
      'src/app/sourcePanelModel.ts',
      'src/app/paperPanelModel.ts',
      'src/app/personPanelModel.ts',
      'src/app/relatedObjectSectionModels.ts',
      'src/components/RelatedObjectSection.tsx',
      'src/components/ObjectPanelShared.tsx',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const resolvedConfigSource = readFileSync('src/domain/objectKindResolvedConfig.ts', 'utf8')

    expect(source).toMatch(/\bObjectKindRelatedSectionConfig\b/)
    expect(source).not.toMatch(/import type \{ RelatedSectionConfig \} from ['"].*objectKindRegistry['"]/)
    expect(resolvedConfigSource).not.toMatch(/\bexport type RelatedSectionConfig\b/)
  })

  it('keeps workspace panel direct-save dispatch on the descriptor and one transcript save', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')
    const directSaveStart = markerIndex(source, 'function isDirectSaveObjectPanel')
    const directSaveEnd = markerIndex(source, 'const namedSave = ', directSaveStart)
    const directSaveSource = source.slice(directSaveStart, directSaveEnd)

    expect(directSaveSource).toMatch(/\bkindDirectDraftSave\b/)
    expect(directSaveSource).toMatch(/\bsaveByIdDirect\b/)
    expect(directSaveSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(directSaveSource).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId)\b/)
    expect(directSaveSource).not.toMatch(/panel\.type === 'task'/)
    expect(directSaveSource).not.toMatch(/panel\.type === 'note'/)
    expect(directSaveSource).not.toMatch(/panel\.type === 'transcript'/)
    expect(directSaveSource).not.toMatch(/panel\.type === 'paper'/)
    expect(directSaveSource).not.toMatch(/panel\.type === 'source'/)
  })

  it('keeps workspace panel editor-state dispatch on object panel id helpers', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')
    const dispatchStart = markerIndex(source, 'function stateForObjectPanel<')
    const dispatchEnd = markerIndex(source, 'export interface WorkspacePanelAutosaveDeps')
    const dispatchSource = source.slice(dispatchStart, dispatchEnd)

    expect(dispatchSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(dispatchSource).not.toMatch(/ByKind\b/)
    expect(dispatchSource).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId)\b/)
    expect(dispatchSource).not.toMatch(/panel\.type === 'task'/)
    expect(dispatchSource).not.toMatch(/panel\.type === 'note'/)
    expect(dispatchSource).not.toMatch(/panel\.type === 'transcript'/)
    expect(dispatchSource).not.toMatch(/panel\.type === 'paper'/)
    expect(dispatchSource).not.toMatch(/panel\.type === 'source'/)
  })

  it('keeps workspace panel base draft lookup on object panel id helpers', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')
    const baseDraftStart = markerIndex(source, 'export function baseDraftFieldsForPanel')
    const autosaveModeStart = markerIndex(source, 'export function autosaveModeForWorkspacePanel')
    const baseDraftSource = source.slice(baseDraftStart, autosaveModeStart)

    expect(baseDraftSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(baseDraftSource).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId|personId|projectId)\b/)
  })

  it('keeps workspace panel autosave draft keys on object panel id helpers', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')
    const draftKeyStart = markerIndex(source, 'export function autosaveDraftKeyForWorkspacePanel')
    const draftKeyEnd = markerIndex(source, 'type PanelBaseRecord')
    const draftKeySource = source.slice(draftKeyStart, draftKeyEnd)

    expect(draftKeySource).toMatch(/\bobjectPanelObjectId\b/)
    expect(draftKeySource).not.toMatch(/\bpanel\.(personId|projectId)\b/)
  })

  it('keeps workspace panel rename saves on object panel id helpers', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')
    const saveStart = markerIndex(source, 'export function saveWorkspacePanelDraft')
    const saveSource = source.slice(saveStart)

    expect(saveSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(saveSource).not.toMatch(/\bpanel\.(personId|projectId)\b/)
  })

  it('keeps workspace panel draft mappings free of direct object id field reads', () => {
    const source = readFileSync('src/app/workspacePanelDraft.ts', 'utf8')

    expect(source).toMatch(/\bobjectPanelObjectId\b/)
    expect(source).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId|personId|projectId)\b/)
  })

  it('keeps workspace panel discard cleanup on shared object draft key helpers', () => {
    const source = readFileSync('src/app/discardWorkspacePanelDrafts.ts', 'utf8')
    const discardStart = markerIndex(source, 'export function discardWorkspacePanelDrafts')
    const discardSource = source.slice(discardStart)

    expect(discardSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(source).toMatch(/\bfunction discardObjectDraftAndEditState\b/)
    // APP-2: no name-backed draft keys at all.
    expect(source).not.toMatch(/\bnameBackedObjectDraftKeys\b/)
    // KIND-2: every kind's id-keyed drafts go through one generic call, not a per-kind list.
    expect(discardSource).toMatch(/\bdiscardObjectDraftAndEditState\(kind, objectId/)
    // APP-2: every kind's draft is keyed by its object id; no kind has a draft key of its own.
    expect(discardSource).not.toMatch(/\bcustomPanelDraftKey\b/)
    expect(discardSource).not.toMatch(/\blegacyProjectDraftKey\b/)
    expect(discardSource).not.toMatch(/discardObjectEditState\(\[`(task|note|transcript|document):/)
    expect(discardSource).not.toMatch(/uniqueInOrder\(\[nameKey,\s*`(person|project):/)
    expect(discardSource).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId|personId|projectId)\b/)
  })

  it('keeps app-state object panel validation on object-kind registry helpers', () => {
    const source = readFileSync('src/app/appState.ts', 'utf8')
    const validationStart = markerIndex(source, 'export function isPersistableWorkspacePanel')
    const validationEnd = markerIndex(source, 'function currentTabLayout')
    const validationSource = source.slice(validationStart, validationEnd)

    expect(validationSource).toMatch(/\bisObjectWorkspacePanel\b/)
    expect(validationSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(validationSource).not.toMatch(/panel\.type === 'task'/)
    expect(validationSource).not.toMatch(/panel\.type === 'note'/)
    expect(validationSource).not.toMatch(/panel\.type === 'paper'/)
    expect(validationSource).not.toMatch(/panel\.type === 'source'/)
    expect(validationSource).not.toMatch(/panel\.type === 'transcript'/)
    expect(validationSource).not.toMatch(/panel\.type === 'person'/)
    expect(validationSource).not.toMatch(/panel\.type === 'project'/)
  })

  it('keeps list filter sort options and main object popup routing config-driven', () => {
    const controlsSource = readFileSync('src/components/ListFilterControls.tsx', 'utf8') + readFileSync('src/components/listFilterParts.tsx', 'utf8')
    const configSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(configSource).toMatch(/\bobjectListSortOptionsByKind\b/)
    expect(configSource).toMatch(/\btaskModeFilterOptions\b/)
    expect(configSource).toMatch(/\bbooleanPresenceFilterOptions\b/)
    expect(configSource).toMatch(/\bobjectListBooleanPresenceFilterConfigs\b/)
    expect(configSource).toMatch(/\bobjectListScopedFilterConfigs\b/)
    expect(configSource).toMatch(/\bobjectListUsesScopedFilters\b/)
    expect(configSource).toMatch(/\bobjectListMainFilterControlConfigs\b/)
    expect(configSource).toMatch(/\bobjectListMainFilterControlId\b/)
    expect(configSource).toMatch(/\bobjectListMainFilterLabel\b/)
    expect(configSource).toMatch(/\bobjectListMainFilterGroupLabel\b/)
    expect(configSource).toMatch(/\brelatedFilterControlsByKind\b/)
    expect(configSource).not.toMatch(/if \(relatedKind === 'task'\)/)
    expect(configSource).not.toMatch(/if \(relatedKind === 'note'\)/)
    expect(configSource).not.toMatch(/if \(relatedKind === 'project'\)/)
    expect(controlsSource).toMatch(/\bobjectListSortOptionsForKind\b/)
    expect(controlsSource).toMatch(/\btaskModeFilterOptionsFor\b/)
    expect(controlsSource).toMatch(/\bbooleanPresenceFilterOptions\b/)
    expect(controlsSource).toMatch(/\bBooleanPresenceFilterControls\b/)
    expect(controlsSource).toMatch(/\bfunction TaskProjectFilter\b/)
    expect(controlsSource).toMatch(/\bfunction TaskAssigneeFilter\b/)
    expect(controlsSource).toMatch(/\bfunction NoteReferenceFilterControls\b/)
    expect(controlsSource).toMatch(/\bfunction NoteUpdatedDateFilterControls\b/)
    expect(controlsSource).toMatch(/\bfunction RecordedObjectControls\b/)
    expect(controlsSource).toMatch(/\brecordedObjectFilterConfigs\b/)
    expect(controlsSource).toMatch(/\bobjectListMainFilterLabel\b/)
    expect(controlsSource).toMatch(/\bobjectListMainFilterGroupLabel\b/)
    expect(controlsSource).toMatch(/\bobjectListMainFilterControlConfigs\b/)
    expect(controlsSource).toMatch(/\bobjectListMainFilterControlId\b/)
    expect(controlsSource).toMatch(/\bobjectListUsesScopedFilters\b/)
    expect(controlsSource).toMatch(/\brelatedFilterControlsFor\b/)
    expect(controlsSource).toMatch(/\brecordedObjectControlsByKind\b/)
    expect(controlsSource).toMatch(/\bmainObjectControlsByKind\b/)
    for (const kind of ['task', 'note', 'project']) expect(readFileSync(`src/app/kindHooks/${kind}.ui.tsx`, 'utf8')).toMatch(/\brelatedFilterControls: \(ctx\)/)
    expect(configSource).toMatch(/\brecordedObjectFilterConfigs\b/)
    expect(controlsSource).not.toMatch(/const transcriptControls = \(\s*<div className="object-list-controls"/)
    expect(controlsSource).not.toMatch(/const pageControls = \(\s*<div className="object-list-controls"/)
    expect(controlsSource).not.toMatch(/const transcriptControls = <RecordedObjectControls/)
    expect(controlsSource).not.toMatch(/const pageControls = <RecordedObjectControls/)
    expect(controlsSource).not.toMatch(/<RecordedObjectControls label="Transcript" kind="transcript"/)
    expect(controlsSource).not.toMatch(/<RecordedObjectControls label="Page" kind="paper"/)
    expect(controlsSource).not.toMatch(/aria-label="(Task|People|Project|Note|Source) list filters"/)
    expect(controlsSource).not.toMatch(/currentPopover\.kind === 'task' \? relatedTaskControls/)
    expect(controlsSource).not.toMatch(/currentPopover\.kind === 'task' && currentPopover\.scope === 'main'/)
    expect(controlsSource).not.toMatch(/if \(kind === 'task'\)/)
    expect(controlsSource).not.toMatch(/currentPopover\.kind === 'note' \? relatedNoteControls/)
    expect(controlsSource).not.toMatch(/currentPopover\.kind === 'project' \? relatedProjectControls/)
    expect(controlsSource).not.toMatch(/task:\s*taskControls,\s*transcript:\s*recordedObjectControlsByKind\.transcript,\s*paper:\s*recordedObjectControlsByKind\.paper/)
    expect(controlsSource).not.toMatch(/\bconst hasTaskFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasTranscriptFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasPageFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasPeopleFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasProjectFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasNoteFilters\b/)
    expect(controlsSource).not.toMatch(/\bconst hasDocumentFilters\b/)
    expect(controlsSource).not.toMatch(/\btaskSortOptions\b/)
    expect(controlsSource).not.toMatch(/\bnoteSortOptions\b/)
    expect(controlsSource).not.toMatch(/\bpeopleSortOptions\b/)
    expect(controlsSource).not.toMatch(/\bprojectSortOptions\b/)
    expect(controlsSource).not.toMatch(/<option value="waiting">/)
    expect(controlsSource).not.toMatch(/<option value="yes">Yes<\/option>/)
    expect(controlsSource).not.toMatch(/People has open tasks filter/)
    expect(controlsSource).not.toMatch(/Project has overdue tasks filter/)
    expect(controlsSource).not.toMatch(/Related project has notes filter/)
    expect(controlsSource).not.toMatch(/<select aria-label="Task project filter"/)
    expect(controlsSource).not.toMatch(/<select aria-label="Task assignee filter"/)
    expect(controlsSource).not.toMatch(/<select aria-label="Related task project filter"/)
    expect(controlsSource).not.toMatch(/<select aria-label="Related task assignee filter"/)
    expect(controlsSource).not.toMatch(/<SelectFilter label="Project" ariaLabel="Note project filter"/)
    expect(controlsSource).not.toMatch(/<SelectFilter label="Task" ariaLabel="Note task filter"/)
    expect(controlsSource).not.toMatch(/<SelectFilter label="Project" ariaLabel="Related note project filter"/)
    expect(controlsSource).not.toMatch(/<DateFilter label="Updated from" ariaLabel="Note updated from filter"/)
    expect(controlsSource).not.toMatch(/<DateFilter label="Updated from" ariaLabel="Related note updated from filter"/)
  })

  it('keeps derived list reference options and count previews on list config', () => {
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const listOptionsSource = readFileSync('src/app/readModelListOptions.ts', 'utf8')
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')

    expect(derivedSource).not.toMatch(/\bobjectListReferenceOptionKinds\b/)
    expect(derivedSource).toMatch(/\breadModelListOptionOutputs\b/)
    expect(derivedSource).not.toMatch(/\breadModelReferenceOptionsForKinds\b/)
    expect(derivedSource).not.toMatch(/\bbuildDerivedListOptionOutputs\b/)
    expect(listOptionsSource).toMatch(/\bobjectListReferenceOptionKinds\b/)
    expect(listOptionsSource).toMatch(/\bobjectListReferenceOptionOutputKey\b/)
    expect(listOptionsSource).toMatch(/\btaskReadModelFilterOptionOutputConfigs\b/)
    expect(listOptionsSource).toMatch(/\breadModelReferenceOptionsForKinds\b/)
    expect(listOptionsSource).toMatch(/\breadModelListFilterOptions\b/)
    expect(listOptionsSource).not.toMatch(/\btaskReadModelFilterOptions\b/)
    expect(listOptionsSource).not.toMatch(/taskListProjectOptions:\s*taskFilterOptions\.projectIds/)
    expect(listOptionsSource).not.toMatch(/taskListAssigneeOptions:\s*taskFilterOptions\.assigneeIds/)
    expect(listOptionsSource).not.toMatch(/listProjectOptions:\s*listReferenceOptions\.project/)
    expect(listOptionsSource).not.toMatch(/listPersonOptions:\s*listReferenceOptions\.person/)
    expect(listOptionsSource).not.toMatch(/listTaskOptions:\s*listReferenceOptions\.task/)
    expect(listOptionsSource).not.toMatch(/listTranscriptOptions:\s*listReferenceOptions\.transcript/)
    expect(derivedSource).not.toMatch(/readModelIdsForKind\(workspaceIndex,\s*'project'\)/)
    expect(derivedSource).not.toMatch(/readModelIdsForKind\(workspaceIndex,\s*'person'\)/)
    expect(derivedSource).not.toMatch(/readModelIdsForKind\(workspaceIndex,\s*'task'\)/)
    expect(derivedSource).not.toMatch(/readModelIdsForKind\(workspaceIndex,\s*'transcript'\)/)
    expect(metaSource).toMatch(/\bobjectListPersonPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonCountLabels\b/)
    expect(metaSource).toMatch(/\bobjectListProjectPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListProjectCountLabels\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonCountMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListProjectCountMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListPaperCountMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bconfiguredCountMetaItemsForKind\b/)
    expect(metaSource).not.toMatch(/\bobjectListCountLabelsForKind\b/)
    expect(metaSource).not.toMatch(/\bobjectListCountMetaEntriesForKind\b/)
    expect(metaSource).not.toMatch(/\bconfiguredCountLabelsForKind\b/)
    expect(metaSource).not.toMatch(/const \[tasksConfig,\s*projectsConfig,\s*transcriptsConfig\]/)
    expect(metaSource).not.toMatch(/const \[tasksConfig,\s*subtasksConfig,\s*subprojectsConfig,\s*transcriptsConfig\]/)
    expect(metaSource).not.toMatch(/countLabel\(taskCount,\s*'task'\)/)
    expect(metaSource).not.toMatch(/countLabel\(projectCount,\s*'project'\)/)
    expect(metaSource).not.toMatch(/countLabel\(transcriptCount,\s*'transcript'\)/)
  })

  it('keeps list person reference meta item construction centralized', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const rendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(metaSource).toMatch(/\bpersonReferenceMetaItems\b/)
    expect(rendererSource).toMatch(/\bfunction personReferenceMetaItems\b/)
    expect(metaSource).not.toMatch(/\bfunction personRoleMetaItems\b/)
    expect(metaSource).not.toMatch(/\bfunction participantRoleMetaItems\b/)
    expect(metaSource).not.toMatch(/\bfunction participantReferenceMetaItems\b/)
    expect(metaSource).not.toMatch(/\bfunction projectMemberReferenceMetaItems\b/)
    expect(rendererSource).toMatch(/\bobjectListPersonMetaIconRenderers\b/)
    expect(rendererSource).toMatch(/\bobjectListPersonReferenceMetaId\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonMetaIconRenderers\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonReferenceMetaId\b/)
    expect(metaSource).toMatch(/\bobjectListPersonRolePreviewMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListPersonRolePreviewResolvedMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListParticipantPreviewMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListParticipantPreviewResolvedMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListProjectMemberPreviewMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListProjectMemberPreviewResolvedMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListOwnerPersonPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonReferenceMetaId\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListNamedPersonReferences\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonReferenceMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewIds\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewLabels\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewLabels\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewNames\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewResolvedMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListPersonRolePreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListParticipantPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListProjectMemberPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bfunction objectListOwnerPersonPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonReferenceMetaConfigs\b/)
    expect(metaSource).not.toMatch(/\bObjectListPersonReferenceMetaConfig\b/)
    expect(metaSource).not.toMatch(/\bfunction namedPersonReferenceMetaItems\b/)
    expect(metaSource).not.toMatch(/config\.icon === 'users' \? Users : User/)
    expect(metaSource).not.toMatch(/config\.id \?\? `\$\{config\.idPrefix\}:\$\{person\.id\}`/)
    expect(metaSource).not.toMatch(/refs\.map\(\(person\)\s*=>\s*\(\{\s*id:\s*person\.id,\s*label:\s*person\.name\s*\}\)\)/s)
    expect(metaSource).not.toMatch(/id:\s*`participant:\$\{person\.id\}`/)
    expect(metaSource).not.toMatch(/id:\s*`person:\$\{person\.id\}`/)
  })

  it('keeps pinned list meta item composition centralized', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const rendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')

    expect(metaSource).toMatch(/\bpinnedListMetaItems\b/)
    expect(rendererSource).toMatch(/\bfunction pinnedListMetaItems\b/)
    expect(rendererSource).toMatch(/\bpinnedMetaItem\b/)
    expect(metaSource).not.toMatch(/\bpinnedMetaItem\b/)
    expect(metaSource).not.toMatch(/filter\(\(item\): item is DockListMetaItem => Boolean\(item\)\)/)
  })

  it('keeps list project and task relationship meta item construction centralized', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const referenceResolverSource = readFileSync('src/app/listReferenceResolvers.ts', 'utf8')
    const rendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(metaSource).toMatch(/\bconfiguredTextMetaItems\b/)
    expect(rendererSource).toMatch(/\bfunction configuredTextMetaItem\b/)
    expect(rendererSource).toMatch(/\bobjectListMetaIconRenderers\b/)
    expect(rendererSource).toMatch(/\bobjectListTextMetaIconRenderers\b/)
    expect(rendererSource).toMatch(/\btextMetaItemWhenPresent\b/)
    expect(metaSource).not.toMatch(/\bfunction configuredTextMetaItem\b/)
    expect(metaSource).not.toMatch(/\bobjectListMetaIconRenderers\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextMetaIconRenderers\b/)
    expect(metaSource).not.toMatch(/\btextMetaItemWhenPresent\b/)
    expect(metaSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListDocumentPreviewTextMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListChatPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextMetaConfigs\b/)
    expect(listConfigSource).toMatch(/\bobjectListPersonPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListProjectPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListResolvedReferenceLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListDateTextMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListDateTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListRelatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListProjectRelatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListTaskRelatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListDocumentPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListNotePreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListNoteTaskTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListParentProjectTextMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListParentProjectTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptDurationLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptDurationMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bsearchResultMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextCountMetaConfigs\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextCountLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextCountMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListChatPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListChatMessageCountTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListChatPreviewTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextMetaConfigs\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextCountMetaConfigs\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextCountMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextCountLabel\b/)
    expect(metaSource).not.toMatch(/\bobjectListTextMetaLabel\b/)
    expect(metaSource).not.toMatch(/config\.prefix \?\? ''/)
    expect(metaSource).not.toMatch(/if \(icon === 'task'\) return <ListTodo/)
    expect(metaSource).not.toMatch(/if \(icon === 'project'\) return <FolderKanban/)
    expect(metaSource).not.toMatch(/if \(icon === 'calendar'\) return <CalendarDays/)
    expect(metaSource).not.toMatch(/if \(icon === 'duration'\) return <Timer/)
    expect(metaSource).not.toMatch(/if \(icon === 'source'\) return <FileText/)
    expect(metaSource).not.toMatch(/textMetaItemWhenPresent\('parentProject'/)
    expect(metaSource).not.toMatch(/objectListTextMetaConfigs\.parentProject/)
    expect(metaSource).not.toMatch(/\bobjectListParentProjectTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/textMetaItemWhenPresent\('project'/)
    expect(metaSource).not.toMatch(/textMetaItemWhenPresent\('task'/)
    expect(metaSource).not.toMatch(/\bobjectListProjectRelatedTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListTaskRelatedTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListProjectTextMetaEntry\b/)
    expect(metaSource).toMatch(/\blistProjectReferenceLabelResolver\b/)
    expect(metaSource).toMatch(/\blistTaskReferenceLabelResolver\b/)
    // One label owner (READ-1/KIND-2): list labels come from the whole-vault reference resolution, not loaded records.
    expect(referenceResolverSource).toMatch(/\bobjectReferenceResolutionFor\b/)
    expect(referenceResolverSource).not.toMatch(/\b(projectReferenceLabel|taskReferenceLabel)\b/)
    expect(referenceResolverSource).toMatch(/\bfunction listProjectReferenceLabelResolver\b/)
    expect(referenceResolverSource).toMatch(/\bfunction listTaskReferenceLabelResolver\b/)
    expect(metaSource).not.toMatch(/\bprojectReferenceLabel\b/)
    expect(metaSource).not.toMatch(/\btaskReferenceLabel\b/)
    expect(metaSource).not.toMatch(/parentProjectLabel:\s*projectReferenceLabel\(/)
    expect(metaSource).not.toMatch(/taskLabel:\s*taskReferenceLabel\(/)
    expect(metaSource).not.toMatch(/\bobjectListChatMessageCountTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListChatPreviewTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/objectListUriTextMetaEntry\(row\.canonicalUri \|\| row\.uri\)/)
    expect(metaSource).not.toMatch(/objectListUriTextMetaEntry\(record\.canonicalUri \|\| record\.uri\)/)
    expect(metaSource).not.toMatch(/objectListTextMetaConfigs\.noteTask/)
    expect(metaSource).not.toMatch(/\bfunction projectReferenceMetaItem\b/)
    expect(metaSource).not.toMatch(/\bfunction taskReferenceMetaItem\b/)
    expect(metaSource).not.toMatch(/isVisiblePreviewReference\(options\.hiddenPreviewContext,\s*'project',\s*project\?\.parentProjectId\)/)
    expect(metaSource).not.toMatch(/isVisiblePreviewReference\(options\.hiddenPreviewContext,\s*'project',\s*row\.parentProjectId\)/)
    expect(metaSource).not.toMatch(/isVisiblePreviewReference\(options\.hiddenPreviewContext,\s*'task',\s*note\.taskId\)/)
  })

  it('keeps list dated, duration, and document meta item construction centralized', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const rendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')
    const dockItemSource = readFileSync('src/components/dockItem.tsx', 'utf8')
    const exportedBuildersSource = metaSource.slice(markerIndex(metaSource, 'export function projectListMetaItems'))
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(metaSource).toMatch(/\bconfiguredTextMetaItems\b/)
    expect(metaSource).not.toMatch(/\bfunction configuredTextMetaItem\b/)
    expect(rendererSource).toMatch(/\bfunction configuredTextMetaItem\b/)
    expect(metaSource).toMatch(/\btranscriptRecordPreviewMetaItems\b/)
    expect(metaSource).toMatch(/\bpaperRecordPreviewMetaItems\b/)
    expect(metaSource).toMatch(/\bchatPreviewMetaItems\b/)
    expect(metaSource).toMatch(/\blistPaperRecordPreviewRelationshipCounts\b/)
    expect(metaSource).not.toMatch(/\bpageRelatedTaskIds\b/)
    expect(metaSource).not.toMatch(/\bpageRelatedNoteIds\b/)
    expect(listConfigSource).toMatch(/date:\s*\{\s*id:\s*'date',\s*icon:\s*'calendar',\s*dateStyle:\s*'compactWeekdayDate'\s*\}/)
    expect(listConfigSource).toMatch(/chatUpdated:\s*\{\s*id:\s*'updated',\s*icon:\s*'calendar',\s*dateStyle:\s*'dateTime'\s*\}/)
    expect(listConfigSource).toMatch(/\bobjectListTextMetaConfigs\b/)
    expect(listConfigSource).toMatch(/\bobjectListOptionalDatePreviewTextMetaLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListOptionalDatePreviewTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptPreviewMetaLabels\b/)
    expect(listConfigSource).toMatch(/\bobjectListTranscriptPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(listConfigSource).toMatch(/\bobjectListDatePreviewTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListUpdatedDateTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListChatUpdatedTextMetaEntry\b/)
    expect(listConfigSource).toMatch(/\bobjectListChatPreviewTextMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListTranscriptPreviewTextMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListPaperPreviewTextMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListPaperRecordPreviewMetaEntries\b/)
    expect(metaSource).toMatch(/\bobjectListNotePreviewTextMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListDatePreviewTextMetaEntry\b/)
    expect(metaSource).toMatch(/\bobjectListChatPreviewTextMetaEntries\b/)
    expect(exportedBuildersSource).not.toMatch(/textMetaItemWhenPresent\('date'/)
    expect(exportedBuildersSource).not.toMatch(/textMetaItemWhenPresent\('updated'/)
    expect(exportedBuildersSource).not.toMatch(/textMetaItemWhenPresent\('duration'/)
    expect(exportedBuildersSource).not.toMatch(/textMetaItemWhenPresent\('mediaType'/)
    expect(exportedBuildersSource).not.toMatch(/textMetaItemWhenPresent\('uri'/)
    expect(dockItemSource).not.toMatch(/\bexport function transcriptPreviewMeta\b/)
    expect(dockItemSource).not.toMatch(/\bexport function transcriptPreviewMetaItems\b/)
    expect(dockItemSource).not.toMatch(/\bexport function documentPreviewMetaItems\b/)
    expect(dockItemSource).not.toMatch(/\bexport function pagePreviewMetaItems\b/)
    expect(dockItemSource).not.toMatch(/\bexport function chatPreviewMetaItems\b/)
    expect(dockItemSource).not.toMatch(/textMetaItemWhenPresent\('mediaType'/)
    expect(dockItemSource).not.toMatch(/textMetaItemWhenPresent\('uri'/)
    expect(dockItemSource).not.toMatch(/textMetaItemWhenPresent\('messages'/)
    expect(dockItemSource).not.toMatch(/textMetaItemWhenPresent\('preview'/)
    expect(dockItemSource).not.toMatch(/countMetaItemWhenPresent\('tasks'/)
    expect(dockItemSource).not.toMatch(/countMetaItemWhenPresent\('notes'/)
    expect(dockItemSource).not.toMatch(/countMetaItemWhenPresent\('participants'/)
    expect(metaSource).not.toMatch(/'compactWeekdayDate'/)
    expect(metaSource).not.toMatch(/'dateTime'/)
    expect(metaSource).not.toMatch(/localDateTextMetaItem\(objectListTextMetaConfigs\.date,[^)]*'compactWeekdayDate'/)
    expect(metaSource).not.toMatch(/options\.includeDate\s*\?\s*objectListDateTextMetaLabel/)
    expect(metaSource).not.toMatch(/options\.includeDate\s*\?\s*localDateTextMetaItem/)
    expect(metaSource).not.toMatch(/\bfunction transcriptDurationMetaItem\b/)
    expect(metaSource).not.toMatch(/\bobjectListOptionalDatePreviewTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListTranscriptDurationTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListNoteTaskTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/\bobjectListUpdatedDateTextMetaEntry\b/)
    expect(metaSource).not.toMatch(/countLabelWithZero\(count,\s*'message',\s*'messages'\)/)
    expect(metaSource).not.toMatch(/countLabelWithZero\(metadata\?\.messageCount,\s*'message',\s*'messages'\)/)
    expect(metaSource).not.toMatch(/\bfunction calendarMetaItem\b/)
    expect(metaSource).not.toMatch(/\bfunction durationMetaItem\b/)
    expect(metaSource).not.toMatch(/\bfunction documentSourceMetaItem\b/)
    expect(metaSource).not.toMatch(/\bfunction uriMetaItem\b/)
  })

  it('keeps list owner/current-user meta item construction centralized', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const exportedBuildersSource = metaSource.slice(markerIndex(metaSource, 'export function projectListMetaItems'))
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')

    expect(metaSource).toMatch(/\bobjectListOwnerPersonPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListOwnerPersonPreviewReferences\b/)
    expect(metaSource).not.toMatch(/\.personReferenceLabel\(/)
    expect(metaSource).not.toMatch(/\bfunction ownerPersonReferenceMetaItem\b/)
    expect(metaSource).not.toMatch(/\bfunction ownerPersonReferenceText\b/)
    expect(metaSource).not.toMatch(/\bobjectListPersonReferenceMetaConfigs\.owner\b/)
    expect(listConfigSource).toMatch(/owner:\s*\{\s*id:\s*'owner',\s*icon:\s*'user'\s*\}/)
    expect(listConfigSource).toMatch(/\bobjectListOwnerPersonReferenceLabel\b/)
    expect(listConfigSource).toMatch(/\bobjectListOwnerPersonReferences\b/)
    expect(listConfigSource).toMatch(/\bobjectListOwnerPersonPreviewReferences\b/)
    expect(listConfigSource).toMatch(/\bobjectListOwnerPersonPreviewMetaEntries\b/)
    expect(metaSource).not.toMatch(/\bobjectListOwnerPersonReferenceLabel\b/)
    expect(metaSource).not.toMatch(/\bisVisiblePreviewReference\b/)
    expect(metaSource).not.toMatch(/\bfunction ownerPersonReferenceLabel\b/)
    expect(metaSource).not.toMatch(/id:\s*'owner'/)
    expect(exportedBuildersSource).not.toMatch(/id:\s*'owner'/)
    expect(exportedBuildersSource).not.toMatch(/ownerId === .*currentUserId/)
    expect(exportedBuildersSource).not.toMatch(/hidden:\s*!/)
    const metaRendererSource = readFileSync('src/app/listMetaItemRenderers.tsx', 'utf8')
    const personReferenceRendererSource = metaRendererSource.slice(
      markerIndex(metaRendererSource, 'export function personReferenceMetaItems'),
      markerIndex(metaRendererSource, 'function listMetaItems'),
    )
    expect(personReferenceRendererSource).not.toMatch(/\[\{\s*id:\s*input\.ownerId,\s*label\s*\}\]/)
    expect(personReferenceRendererSource).not.toMatch(/input\.ownerId && label/)
    expect(personReferenceRendererSource).not.toMatch(/ownerId === .*currentUserId/)
  })

  it('keeps project preview counts on the project read-model row, not in-memory relationship indexes', () => {
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const referenceCountsSource = readFileSync('src/app/listReferenceCounts.ts', 'utf8')
    const derivedProjectSource = readFileSync('src/app/derivedProjectListState.ts', 'utf8')

    expect(metaSource).toMatch(/\blistProjectPreviewReadModelCounts\b/)
    expect(referenceCountsSource).toMatch(/\bfunction listProjectPreviewReadModelCounts\b/)
    expect(metaSource).not.toMatch(/\brelationshipCounts\b/)
    expect(derivedProjectSource).not.toMatch(/\bbuildRelationshipCountIndex\b/)
  })

  it('keeps phone object panel section mapping on object list config', () => {
    const source = readFileSync('src/app/usePhonePanelNavigation.ts', 'utf8')
    const sectionStart = markerIndex(source, 'function phoneSectionForPanel')
    const sectionSource = source.slice(sectionStart)

    expect(sectionSource).toMatch(/\bisObjectWorkspacePanel\b/)
    expect(sectionSource).toMatch(/\bobjectListSectionForKind\b/)
    expect(sectionSource).not.toMatch(/panel\.type === 'task'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'note'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'paper'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'transcript'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'person'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'project'/)
    expect(sectionSource).not.toMatch(/panel\.type === 'source'/)
    expect(sectionSource).not.toMatch(/\$\{panel\.type\}s/)
  })

  it('keeps workspace object title dispatch and native symbols on kind facts', () => {
    const source = readFileSync('src/app/workspacePanelTitle.tsx', 'utf8')
    const titleStart = markerIndex(source, 'function computeObjectWorkspacePanelTitle')
    const titleEnd = markerIndex(source, 'function computeWorkspacePanelTooltip')
    const titleSource = source.slice(titleStart, titleEnd)
    const native = readFileSync('src/domain/objectKindConfig.ts', 'utf8')
    const nativeStart = markerIndex(native, 'export function objectKindNativeSymbol')
    const nativeEnd = markerIndex(native, 'export function objectKindDisplayNameForNewAction')
    const nativeSource = native.slice(nativeStart, nativeEnd)

    expect(source).toMatch(/\bpanelTitleFor\b/)
    expect(titleSource).toMatch(/\bobjectPanelObjectId\b/)
    expect(titleSource).toMatch(/\bisObjectWorkspacePanel\b/)
    expect(titleSource).toMatch(/\bcomputeObjectWorkspacePanelTitle\b/)
    expect(titleSource).not.toMatch(/\bpanel\.(taskId|noteId|transcriptId|paperId|sourceId|personId|projectId)\b/)
    expect(titleSource).not.toMatch(/panel\.type === 'task'/)
    expect(titleSource).not.toMatch(/panel\.type === 'note'/)
    expect(titleSource).not.toMatch(/panel\.type === 'paper'/)
    expect(titleSource).not.toMatch(/panel\.type === 'source'/)
    expect(titleSource).not.toMatch(/panel\.type === 'transcript'/)
    expect(titleSource).not.toMatch(/panel\.type === 'person'/)
    expect(titleSource).not.toMatch(/panel\.type === 'project'/)
    expect(nativeSource).toMatch(/kindFacts\[kind\]\.sfSymbol/)
    expect(nativeSource).not.toMatch(/kind === 'person'/)
    expect(nativeSource).not.toMatch(/kind === 'project'/)
    expect(nativeSource).not.toMatch(/kind === 'task'/)
    expect(nativeSource).not.toMatch(/kind === 'note'/)
    expect(nativeSource).not.toMatch(/kind === 'transcript'/)
    expect(nativeSource).not.toMatch(/kind === 'source'/)
  })

  it('keeps workspace tab phone action ownership on shared panel predicates', () => {
    const source = readFileSync('src/components/WorkspaceTabs.tsx', 'utf8')

    expect(source).toMatch(/\bpanelOwnsPhoneActionBar\b/)
    expect(source).not.toMatch(/\['task',\s*'note',\s*'paper',\s*'transcript',\s*'person',\s*'project',\s*'source'/)
  })

  it('keeps dock list object-kind predicates on schema-derived helpers', () => {
    const source = readFileSync('src/components/useDockList.tsx', 'utf8')

    expect(source).toMatch(/\bisObjectKind\b/)
    expect(source).not.toMatch(/kind === 'person' \|\| kind === 'project' \|\| kind === 'task'/)
    expect(source).not.toMatch(/kind === 'note' \|\| kind === 'transcript' \|\| kind === 'paper' \|\| kind === 'source'/)
  })

  it('keeps reference-field create labels on object-kind UI labels', () => {
    const source = readFileSync('src/components/ReferenceField.tsx', 'utf8')

    expect(source).toMatch(/\breferenceTargetConfig\(refKind\)/)
    expect(source).toMatch(/\bobjectKindUiLabel\(refKind as ObjectKind\)\.toLowerCase\(\)/)
    expect(source).not.toMatch(/\bfunction referenceKindLabel\b/)
    expect(source).not.toMatch(/if \(kind === 'person'\) return 'person'/)
  })

  it('keeps object-kind id prefixes on the canonical object storage config', () => {
    const source = readFileSync('src/domain/objectStorage.ts', 'utf8')

    expect(source).toMatch(/\bnormalObjectStorageConfigs\b/)
    expect(source).toMatch(/\bnormalObjectStorageConfigs: \{ \[K in NormalObjectStorageKind\]: NormalObjectStorageConfig/)
    expect(source).toMatch(/\breturn objectStorageConfig\(kind\)\.idPrefix/)
    expect(source).not.toMatch(/if \(kind === 'transcript'\) return 'transcript'/)
    expect(source).not.toMatch(/kind === 'project' \? 'project' : kind/)
  })

  it('keeps vault identity object tab restoration on object-kind helpers', () => {
    const source = readFileSync('src/platform/vaultIdentity.ts', 'utf8')

    expect(source).toMatch(/\bisObjectKind\b/)
    expect(source).toMatch(/\bobjectPanelIdKey\b/)
    expect(source).not.toMatch(/\bRESTORABLE_OBJECT_KINDS\b/)
    expect(source).not.toMatch(/\['task',\s*'note',\s*'paper',\s*'source',\s*'transcript',\s*'person',\s*'project'\]/)
    expect(source).not.toMatch(/\$\{tab\.type\}Id/)
  })

  it('keeps object action tests on object-kind registry fixtures', () => {
    const source = [
      'src/app/makeRunAppAction.test.ts',
      'src/app/objectPinDeleteActions.test.ts',
    ].map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(source).toMatch(/\bobjectKinds\b/)
    expect(source).not.toMatch(/\['person',\s*'project',\s*'task',\s*'note',\s*'transcript',\s*'paper',\s*'source'\]/)
  })

  it('keeps new-object command ids derived from object kind types', () => {
    const configSource = readFileSync('src/domain/objectKindConfig.ts', 'utf8')
    const sidebarSource = readFileSync('src/app/sidebarRegistry.tsx', 'utf8')
    const macSource = readFileSync('src/platform/appCommandTypes.ts', 'utf8')

    expect(configSource).toMatch(/\bexport type NewObjectActionId = `new\.\$\{ObjectKind \| 'chat'\}`/)
    expect(sidebarSource).toMatch(/\bexport type SidebarNewActionId = NewObjectActionId\b/)
    expect(macSource).toMatch(/\|\s*NewObjectActionId\b/)
    expect(sidebarSource).not.toMatch(/\|\s*'new\.person'\s*\|\s*'new\.project'\s*\|\s*'new\.task'/)
    expect(macSource).not.toMatch(/\|\s*'new\.task'\s*\n\s*\|\s*'new\.note'\s*\n\s*\|\s*'new\.project'/)
  })

  it('keeps object-kind UI labels centralized without paper-specific page wording', () => {
    const configSource = readFileSync('src/domain/objectKindConfig.ts', 'utf8')
    const noteSource = readFileSync('src/app/noteEmbeddedObjects.ts', 'utf8')
    const tabOverviewSource = readFileSync('src/components/PhoneTabOverview.tsx', 'utf8')
    const phoneActionBarSource = readFileSync('src/components/phoneActionBarModel.tsx', 'utf8')

    expect(configSource).toMatch(/\bexport function objectKindUiLabel\b/)
    expect(configSource).not.toMatch(/kind === 'paper'[\s\S]*return 'Page'/)
    for (const source of [noteSource, tabOverviewSource, phoneActionBarSource]) {
      expect(source).toMatch(/\bobjectKindUiLabel\b/)
      expect(source).not.toMatch(/case 'paper': return 'Page'/)
      expect(source).not.toMatch(/kind === 'paper'\)[\s\S]*return 'Page'/)
    }
  })

  it('keeps slash reference prefixes derived from object-kind config', () => {
    const source = readFileSync('src/domain/references.ts', 'utf8')

    expect(source).toMatch(/\bobjectKinds\b/)
    expect(source).toMatch(/\bslashReferencePrefixes\b/)
    expect(source).not.toMatch(/person:\s*'person'[\s\S]*project:\s*'project'[\s\S]*task:\s*'task'[\s\S]*note:\s*'note'[\s\S]*transcript:\s*'transcript'[\s\S]*paper:\s*'paper'[\s\S]*source:\s*'source'/)
  })

  it('keeps object-kind web icon rendering on the descriptor icon, not a kind branch', () => {
    const iconSource = readFileSync('src/components/ObjectKindIcon.tsx', 'utf8')
    const iconTestSource = readFileSync('src/components/ObjectKindIcon.test.tsx', 'utf8')

    expect(iconSource).toMatch(/\bobjectIconRenderers\b/)
    expect(iconSource).toMatch(/kindFacts\[kind\]\.objectIcon/)
    expect(iconTestSource).toMatch(/\bobjectKinds\.map\b/)
    expect(iconSource).not.toMatch(/if \(kind === '(person|project|task|note|transcript|paper|document)'\)/)
  })

  // READ-1: chat lists, menus and the assistant-ui thread list read the chat rows of the read
  // model; no window lists the chat folder or reads every chat file (one chat's own file by id
  // is fine). Only the platform adapters, which expose the call, and the test fakes name it.
  it('keeps chat lists on the read model, never a listing of the chat folder', () => {
    const offenders = sourceFilesUnder('src')
      .filter((file) => !file.startsWith('src/platform/') && !file.startsWith('src/test/') && file !== 'src/vite-env.d.ts')
      .filter((file) => /\blistChatFiles\b|\blistVaultChats\b/.test(readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('keeps SQLite legacy search row helpers removed', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')

    expect(source).not.toMatch(/\bsearch\(kind,\s*query\)/)
    expect(source).not.toMatch(/\bfunction rowsFromPinnedTable\b/)
    expect(source).not.toMatch(/\bfunction indexRowsFromTable\b/)
    expect(source).not.toMatch(/\bfunction searchTableName\b/)
    expect(source).not.toMatch(/\bconst rowDisplayConfigs\b/)
    expect(source).not.toMatch(/\bfunction searchTitleFromRow\b/)
    expect(source).not.toMatch(/\bfunction searchMetaFromRow\b/)
    expect(source).not.toMatch(/\bsearchableFieldKeyOverrides\b/)
    expect(source).not.toMatch(/\blegacySearchWhereConfigs\b/)
    expect(source).not.toMatch(/\bfunction searchWhereForKind\b/)
    expect(source).not.toMatch(/\bfunction defaultSearchWhere\b/)
    expect(source).not.toMatch(/\bnoteDisplayTitle\b/)
    expect(source).not.toMatch(/\btranscriptTitle\b/)
  })

  it('keeps SQLite legacy object lookup APIs removed', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')

    expect(source).not.toMatch(/\bgetObjectByKindAndId\b/)
    expect(source).not.toMatch(/\bfunction objectRowByKindAndId\b/)
    expect(source).not.toMatch(/\bfunction objectByKindAndId\b/)
    expect(source).not.toMatch(/\bfunction objectRowToWorkspaceObject\b/)
    expect(source).not.toMatch(/\blegacyObjectLookup/)
    expect(source).not.toMatch(/\bfunction rowString\b/)
    expect(source).not.toMatch(/\bfunction rowOptionalString\b/)
    expect(source).not.toMatch(/\bfunction rowStringArray\b/)
    expect(source).not.toMatch(/\bfunction rowBoolean\b/)
    expect(source).not.toMatch(/\bfunction rowNumber\b/)
  })

  it('keeps SQLite legacy calendar APIs removed from the index service', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')

    expect(source).toMatch(/\bfunction indexedTableName\b/)
    expect(source).not.toMatch(/\bsearchCalendar\b/)
    expect(source).not.toMatch(/\bCalendarIndexRow\b/)
    expect(source).not.toMatch(/\bCalendarSearchOptions\b/)
    expect(source).not.toMatch(/\bTaskSearchOptions\b/)
    expect(source).not.toMatch(/\blegacyQueryConfigs\b/)
    expect(source).not.toMatch(/\blegacyQueryWhere\b/)
    expect(source).not.toMatch(/\btaskQueryWhere\b/)
    expect(source).not.toMatch(/\bfunction (task|transcript|note)CalendarRows\b/)
    expect(source).not.toMatch(/\blegacyCalendarRows\b/)
    expect(source).not.toMatch(/\blegacyCalendarSearchConfigs\b/)
    expect(source).not.toMatch(/\blegacyCalendarRowBuilders\b/)
    expect(source).not.toMatch(/\blegacySearchWhereConfigs\b/)
    expect(source).not.toMatch(/\bsearchableFieldKeyOverrides\b/)
    expect(source).not.toMatch(/\bfunction searchWhereForKind\b/)
  })

  it('keeps SQLite legacy summary APIs removed', () => {
    const source = readFileSync('src/services/sqliteIndex.ts', 'utf8')

    expect(source).not.toMatch(/\blegacySummary/)
    expect(source).not.toMatch(/\bsummaryRowsFromTable\b/)
    expect(source).not.toMatch(/\bchatSummaryRows\b/)
    expect(source).not.toMatch(/\bobjectRowToSummary\b/)
    expect(source).not.toMatch(/\bgetObjectSummary\b/)
    expect(source).not.toMatch(/\blist(Task|Person|Project|Note|Transcript|Paper|Chat|Source)Summaries\b/)
    expect(source).not.toMatch(/\bAnyObjectSummary\b/)
    expect(source).not.toMatch(/\b(Task|Person|Project|Note|Transcript|Paper|Source|Object)Summary\b/)
    expect(source).not.toMatch(/\bChatSummary\b/)
  })

  it('keeps object repository scoped to lazy object hydration', () => {
    const source = readFileSync('src/services/objectRepository.ts', 'utf8')
    const factoryStart = markerIndex(source, 'export function createObjectRepository')
    const interfaceSource = source.slice(markerIndex(source, 'export interface ObjectRepository'), factoryStart)
    const factorySource = source.slice(factoryStart)
    const workspaceContextSource = readFileSync('src/app/contexts/WorkspaceContext.tsx', 'utf8')

    expect(interfaceSource).toMatch(/\bgetObject\(/)
    expect(interfaceSource).toMatch(/\bgetObjectResult\(/)
    expect(interfaceSource).toMatch(/\binvalidate\(/)
    expect(interfaceSource).toMatch(/\bclearCache\(/)
    expect(source).not.toMatch(/\bobjectRepositorySummaryMethodConfigs\b/)
    expect(source).not.toMatch(/\blistSummariesFromIndex\b/)
    expect(source).not.toMatch(/\bsummaryFromIndex\b/)
    expect(source).not.toMatch(/\bgetObjectSummary\b/)
    expect(source).not.toMatch(/\blist(Task|Person|Project|Note|Transcript|Paper|Source)Summaries\b/)
    expect(source).not.toMatch(/\bgetSummary\b/)
    expect(factorySource).not.toMatch(/\btypeof index\?\.list(Task|Person|Project|Note|Transcript|Paper|Source)Summaries === 'function'/)
    expect(factorySource).not.toMatch(/\bindex\.list(Task|Person|Project|Note|Transcript|Paper|Source)Summaries\(query/)
    expect(factorySource).not.toMatch(/\btypeof index\?\.getObjectSummary === 'function'/)
    expect(workspaceContextSource).toMatch(/\bcreateObjectRepository\(vaultPath\)/)
    expect(workspaceContextSource).not.toMatch(/\bcreateObjectRepository\(workspaceIndex,/)
  })

  it('keeps AppShell person references on read-model person rows', () => {
    const shellSource = readFileSync('src/app/AppShellInner.tsx', 'utf8')
    const compositesSource = readFileSync('src/app/makeAppShellComposites.ts', 'utf8')
    const referencesSource = readFileSync('src/app/contexts/ReferencesContext.tsx', 'utf8')
    const helperSource = readFileSync('src/app/personReferenceReadModel.ts', 'utf8')
    const transcriptRowsSource = readFileSync('src/app/transcriptReadModelRows.ts', 'utf8')
    const objectSummarySource = readFileSync('src/app/objectSummaryReadModel.ts', 'utf8')

    expect(shellSource).toMatch(/\bpersonSummaryForIdFromReadModel\b/)
    expect(shellSource).toMatch(/\blistPersonSummariesFromReadModel\b/)
    expect(compositesSource).toMatch(/\bobjectSummaryForIdFromReadModel\b/)
    expect(compositesSource).not.toMatch(/\bobjectRepository\.getSummary\b/)
    expect(shellSource).not.toMatch(/\bobjectRepository\.listPersonSummaries\b/)
    expect(shellSource).not.toMatch(/\bobjectRepository\.getSummary\('person'/)
    expect(referencesSource).toMatch(/\bpersonNameForIdFromReadModel\b/)
    expect(referencesSource).not.toMatch(/\bobjectRepository\.getSummary\('person'/)
    expect(helperSource).toMatch(/\bqueryPersonReadModelRows\b/)
    expect(helperSource).not.toMatch(/\bobjectRepository\b/)
    expect(helperSource).not.toMatch(/\bobjectRepository\.listPersonSummaries\b/)
    // A dictated reference resolves at its choosing moment through the reader (KIND-3), not a capped page.
    expect(referencesSource).toMatch(/\bchooseReferences\b/)
    expect(existsSync('src/app/transcriptReferenceReadModel.ts')).toBe(false)
    expect(transcriptRowsSource).not.toMatch(/\btranscriptReferenceIdFromReadModel\b/)
    expect(objectSummarySource).toMatch(/\bqueryReadModelListRows\b/)
    expect(objectSummarySource).not.toMatch(/\bobjectRepository\b/)
    expect(objectSummarySource).not.toMatch(/\bswitch\s*\(kind\)/)
  })

  it('keeps local integrity off legacy index search scans', () => {
    const source = readFileSync('src/app/localIntegrity.ts', 'utf8')
    const snapshotSource = readFileSync('src/app/localIntegrityIndexRows.ts', 'utf8')

    expect(source).toMatch(/\blocalIntegrityIndexSnapshot\b/)
    expect(source).not.toMatch(/\bfunction allIndexRows\b/)
    expect(source).not.toMatch(/\bindex\.search\(/)
    expect(source).not.toMatch(/\bworkspaceIndex\.search\(/)
    expect(snapshotSource).toMatch(/\bqueryReadModelListRows\b/)
    expect(snapshotSource).toMatch(/\bqueryChatReadModelRows\b/)
    expect(snapshotSource).toMatch(/\bsearchRowsFromReadModelListRows\b/)
    expect(snapshotSource).toMatch(/\bobjectKinds\.reduce/)
    expect(snapshotSource).not.toMatch(/\b\.search\(/)
  })

  it('keeps task preview subtask counts on SQL read-model rows', () => {
    const taskListSource = readFileSync('src/app/taskListPanelModel.ts', 'utf8')
    const dockItemSource = readFileSync('src/components/dockItem.tsx', 'utf8')
    const listConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')
    const listBodiesSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const panelRenderSource = readFileSync('src/app/panelRenderHelpers.tsx', 'utf8')
    const compositesSource = readFileSync('src/app/makeAppShellComposites.ts', 'utf8')

    expect(taskListSource).toMatch(/\brow\.openSubtaskCount\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskOpenSubtaskCountMetaConfig\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskPreviewMetaConfigs\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskPreviewItemVisible\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskPreviewStatusClassName\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskPreviewDueDateClassName\b/)
    expect(dockItemSource).toMatch(/\bobjectListTaskPreviewAssigneeMetaId\b/)
    expect(dockItemSource).not.toMatch(/\bobjectListCountMetaConfigs\.task\b/)
    expect(readFileSync('kinds/task.kind.toml', 'utf8')).toMatch(/\{\s*id\s*=\s*"subtasks",\s*singular\s*=\s*"subtask",\s*icon\s*=\s*"task"\s*\}/)
    expect(listConfigSource).toMatch(/\bfunction objectListTaskOpenSubtaskCountMetaConfig\b/)
    expect(listConfigSource).toMatch(/\bobjectListTaskPreviewMetaConfigs\b/)
    expect(dockItemSource).not.toMatch(/countLabelWithZero\(preview\.openSubtaskCount,\s*'subtask'\)/)
    expect(dockItemSource).not.toMatch(/id:\s*'status'/)
    expect(dockItemSource).not.toMatch(/id:\s*'dueDate'/)
    expect(dockItemSource).not.toMatch(/id:\s*'updatedAt'/)
    expect(dockItemSource).not.toMatch(/id:\s*'project'/)
    expect(dockItemSource).not.toMatch(/id:\s*'urgent'/)
    expect(dockItemSource).not.toMatch(/label:\s*'Urgent'/)
    expect(dockItemSource).not.toMatch(/`assignee:\$\{assignee\.id\}`/)
    expect(dockItemSource).not.toMatch(/preview-pill-status/)
    expect(dockItemSource).not.toMatch(/preview-pill-date/)
    expect(dockItemSource).not.toMatch(/preview-pill-reference/)
    expect(dockItemSource).not.toMatch(/preview-pill-urgent/)
    expect(dockItemSource).not.toMatch(/preview-pill-overdue/)
    expect(listBodiesSource).not.toMatch(/\bopenSubtasksByTaskId\b/)
    expect(listBodiesSource).not.toMatch(/\btaskOpenSubtaskCountByTaskId\b/)
    expect(panelRenderSource).not.toMatch(/\bopenSubtasksByTaskId\b/)
    expect(panelRenderSource).not.toMatch(/\btaskOpenSubtaskCountByTaskId\b/)
    expect(compositesSource).not.toMatch(/\btaskOpenSubtaskCountByTaskId\b/)
  })

  it('keeps task panel related transcripts on SQL read-model rows', () => {
    const source = readFileSync('src/app/taskPanelModel.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchTranscripts\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedTasks\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedNotes\b/)
    expect(source).toMatch(/\bqueryTranscriptReadModelRows\b/)
  })

  it('keeps workspace task query tools off legacy task search APIs', () => {
    const source = readFileSync('src/app/workspaceQueryTools.ts', 'utf8')
    const depsMatch = source.match(/export type WorkspaceQueryToolsDeps = \{[\s\S]*?\n\}/)
    const depsSource = depsMatch?.[0] ?? ''

    expect(source).not.toMatch(/\bsearchTasks\s*\(/)
    expect(source).not.toMatch(/\.search\('person'/)
    expect(source).not.toMatch(/\.search\('project'/)
    expect(source).not.toMatch(/\.search\('note'/)
    expect(source).not.toMatch(/\.search\('transcript'/)
    expect(source).not.toMatch(/\.search\('chat'/)
    expect(source).not.toMatch(/\btranscriptRecords\b/)
    expect(source).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(source).toMatch(/\bqueryPersonReadModelRows\b/)
    expect(source).toMatch(/\bqueryProjectReadModelRows\b/)
    expect(source).toMatch(/\bqueryNoteReadModelRows\b/)
    expect(source).toMatch(/\bqueryTranscriptReadModelRows\b/)
    expect(source).toMatch(/\bqueryChatReadModelRows\b/)
    expect(depsSource).not.toMatch(/\btaskById\b/)
    expect(depsSource).not.toMatch(/\bnoteById\b/)
    expect(depsSource).not.toMatch(/\btranscriptById\b/)
    expect(depsSource).not.toMatch(/\bpersonById\b/)
    expect(depsSource).not.toMatch(/\bprojectById\b/)
    expect(depsSource).not.toMatch(/\bpreviewPersonNames\b/)
    expect(depsSource).not.toMatch(/\btranscriptPreviewMeta\b/)
  })

  it('keeps task object panel reference controls off full project/transcript collections', () => {
    const source = readFileSync('src/components/TaskObjectPanel.tsx', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    expect(recordsContextDestructure).not.toMatch(/\btranscriptRecords\b/)
    expect(source).toMatch(/\bobjectRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\btaskRecordForIdFromReadModel\b/)
    // References resolve over the whole vault, never against capped reference lists.
    expect(source).toMatch(/\buseObjectReferenceResolution\b/)
    expect(source).not.toMatch(/\b(?:projectReferenceRecords|transcriptReferenceRecords|taskReferenceRecords)\b|\breferenceOptions=/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('task'/)
    expect(source).not.toMatch(/\btaskPanelFallbackRecord\b/)
  })

  it('keeps global search from aggregating per-kind list queries in JavaScript', () => {
    const source = readFileSync('src/services/readModel/queries.ts', 'utf8')
    const start = markerIndex(source, 'export function queryGlobalSearchRowsFromDb')
    const end = markerIndex(source, 'export function explainTaskListQueryFromDb')
    const globalSearchSource = source.slice(start, end)

    expect(globalSearchSource).toMatch(/UNION ALL/)
    expect(globalSearchSource).not.toMatch(/\bquery(Task|Note|Project|Person|Transcript|Source|Paper|Chat)ListRowsFromDb\b/)
    expect(globalSearchSource).not.toMatch(/\bsortGlobalRows\b/)
    expect(globalSearchSource).not.toMatch(/\.slice\(offset,\s*offset\s*\+\s*limit\)/)
  })

  it('derives global-search titles, aliases and related matches from read-model config', () => {
    const source = readFileSync('src/services/readModel/queries.ts', 'utf8')
    const functionStart = markerIndex(source, 'export function queryGlobalSearchRowsFromDb')
    const functionEnd = markerIndex(source, 'export function explainTaskListQueryFromDb')
    const functionSource = source.slice(functionStart, functionEnd)

    expect(functionSource).toMatch(/\breadModelConfigForKind\(kind\)/)
    expect(functionSource).toMatch(/\breadModelTitleSql\(kind, alias\)/)
    expect(functionSource).toMatch(/\blistSqlAlias\(kind\)/)
    expect(source).not.toMatch(/\bconst globalSearch\w*(Builders|Configs)\b/)
    expect(functionSource).not.toMatch(/\bkind\s*===\s*'(task|note|project|person|transcript|document|paper|chat)'/)
    expect(functionSource).not.toMatch(/\bswitch\s*\(kind\)/)
  })

  it('keeps global search natural-language people on the resolver over bounded read-model lookups', () => {
    const hookSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const globalSearchSource = readFileSync('src/app/readModelGlobalSearchRows.ts', 'utf8')

    expect(hookSource).not.toMatch(/\bconst activePersonReadModelRows\b|\bactivePeopleForReadModelGlobalSearch\b/)
    // The one person resolver over the read-model directory (personNameMatches), never a person list.
    expect(globalSearchSource).toMatch(/\bnaturalLanguagePersonResolver\b/)
    expect(globalSearchSource).toMatch(/\bresolvePersonReference\b/)
    expect(globalSearchSource).toMatch(/\bmakePersonDirectory\b/)
    expect(globalSearchSource).not.toMatch(/\bkind:\s*'person'/)
    // No loaded people (the directory is built with none) and no roster.
    expect(globalSearchSource).not.toMatch(/\bpersonRecords\b(?!: \[\])|\bpersonRoster\b/)
  })

  it('keeps calendar preview hydration on SQL read-model rows', () => {
    const hookSource = readFileSync('src/app/useCalendarMemos.ts', 'utf8')
    const calendarRowsSource = readFileSync('src/app/calendarIndexRows.ts', 'utf8')
    const workspaceQueryToolsSource = readFileSync('src/app/workspaceQueryTools.ts', 'utf8')
    // The calendar's kinds read and present their own rows (hooks `calendarRowsById` and `calendarEntry`), so the model is those four modules.
    const modelSource = ['task.ui.tsx', 'transcript.ui.ts', 'note.ui.tsx', 'paper.ui.ts'].map((file) => readFileSync(`src/app/kindHooks/${file}`, 'utf8')).join('\n')
    const entriesSource = readFileSync('src/app/calendarEntries.ts', 'utf8')

    expect(calendarRowsSource).toMatch(/\bqueryCalendarIndexRows\b/)
    // One bounded read of a date range (READ-1), never a whole-vault list read sized by its count.
    expect(calendarRowsSource).toMatch(/\.state\('calendarRows'/)
    expect(calendarRowsSource).not.toMatch(/\bqueryReadModelListRows\b|\bcountReadModelListRows\b|\btotalCount\b/)
    // The kinds read come from the TOML (calendarKinds) and each kind's own filters, not a list of kind names here.
    expect(calendarRowsSource).toMatch(/\bcalendarKinds\b/)
    expect(calendarRowsSource).toMatch(/'calendarRowFilters'/)
    expect(calendarRowsSource).not.toMatch(/\bkind:\s*'(task|transcript|note|paper)'/)
    expect(entriesSource).toMatch(/'calendarRowsById'/)
    expect(calendarRowsSource).not.toMatch(/\bsearchCalendar\b/)
    expect(calendarRowsSource).toMatch(/\ballCalendarIndexRowOptions\b/)
    expect(calendarRowsSource).toMatch(/\bcalendarIndexRowsForDate\b/)
    expect(hookSource).toMatch(/\breadCalendarRows\b/)
    expect(hookSource).not.toMatch(/\bworkspaceIndex\?\.searchCalendar\b/)
    // The day tool reads one day and its truncation, through the same bounded calendar read.
    expect(workspaceQueryToolsSource).toMatch(/\bcalendarRowsForDate\b/)
    expect(workspaceQueryToolsSource).not.toMatch(/\bworkspaceIndex\?\.searchCalendar\b/)
    expect(modelSource).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryNoteReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryTranscriptReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryPaperReadModelRows\b/)
    expect(hookSource).not.toMatch(/\btaskById\b/)
    expect(hookSource).not.toMatch(/\bnoteById\b/)
    expect(hookSource).not.toMatch(/\btranscriptById\b/)
    expect(hookSource).not.toMatch(/\bworkspaceObjects\b/)
    expect(modelSource).toMatch(/\bTaskListRow\b/)
    expect(modelSource).toMatch(/\bNoteListRow\b/)
    expect(modelSource).toMatch(/\bnoteListRowMetaItems\b/)
    expect(modelSource).toMatch(/\btranscriptListRowMetaItems\b/)
    expect(modelSource).not.toMatch(/\btaskById\b/)
    expect(modelSource).not.toMatch(/\bnoteById\b/)
    expect(modelSource).not.toMatch(/\btranscriptById\b/)
    expect(modelSource).not.toMatch(/\btextMetaItemWhenPresent\b/)
    expect(modelSource).not.toMatch(/\bpinnedMetaItem\b/)
    expect(modelSource).not.toMatch(/\bcreateElement\b/)
  })

  it('keeps migrated note list and related-list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/noteReadModelRows.ts',
      'src/app/notePanelModel.ts',
      'src/components/NoteObjectPanel.tsx',
      'src/app/listMetaBuilders.tsx',
      'src/app/taskPanelModel.ts',
      'src/app/personPanelModel.ts',
      'src/components/TranscriptObjectPanel.tsx',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchNotes\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryNoteListRows\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('note'/)
    expect(source).not.toMatch(/\bnotePanelFallbackRecord\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('note'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<NoteRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchNotes\s*\(/)
  })

  it('keeps note object panel reference controls off full task/project/transcript collections', () => {
    const source = readFileSync('src/components/NoteObjectPanel.tsx', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\btasks\b/)
    expect(recordsContextDestructure).not.toMatch(/\bnoteRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bpersonRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bpageRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bsourceRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    expect(recordsContextDestructure).not.toMatch(/\btranscriptRecords\b/)
    expect(source).toMatch(/\buseObjectReferenceResolution\b/)
    expect(source).toMatch(/\bnoteEmbeddedObjectReferences\b/)
    expect(source).toMatch(/\bobjectRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\bnoteRecordForIdFromReadModel\b/)
    // References resolve over the whole vault, never against capped reference lists.
    expect(source).not.toMatch(/\b(?:selectNotePanelModel|projectReferenceRecords|transcriptReferenceRecords|taskReferenceRecords)\b/)
  })

  it('keeps migrated project list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/projectReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchProjects\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryProjectListRows\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('project'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<ProjectRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchProjects\s*\(/)
  })

  it('keeps project object panel related transcripts on SQL read-model rows', () => {
    const source = readFileSync('src/components/ProjectObjectPanel.tsx', 'utf8')
    const modelSource = readFileSync('src/app/projectPanelModel.ts', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\btaskById\b/)
    expect(recordsContextDestructure).not.toMatch(/\btranscriptById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectPanelRecord\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    expect(modelSource).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryProjectReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryTranscriptReadModelRows\b/)
    expect(modelSource).not.toMatch(/\brecordsFromRows\b/)
    expect(modelSource).not.toMatch(/\bsearchTranscripts\b/)
    expect(source).toMatch(/\buseLazyWorkspaceObject<ProjectRecord>\(/)
    expect(source).toMatch(/\bobjectRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\bprojectRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('project'/)
    expect(source).not.toMatch(/\bprojectPanelFallbackRecord\b/)
  })

  it('keeps migrated person list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/personReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchPeople\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryPersonListRows\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('person'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<PersonRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchPeople\s*\(/)
  })

  it('keeps person object panel related sections off full related-object maps', () => {
    const source = readFileSync('src/components/PersonObjectPanel.tsx', 'utf8')
    const modelSource = readFileSync('src/app/personPanelModel.ts', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\btaskById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bnoteById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectById\b/)
    expect(recordsContextDestructure).not.toMatch(/\btranscriptById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bpersonRecords\b/)
    expect(modelSource).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryNoteReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryProjectReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryTranscriptReadModelRows\b/)
    expect(modelSource).not.toMatch(/\brecordsFromRows\b/)
    expect(modelSource).not.toMatch(/\bsearchProjects\b/)
    expect(modelSource).not.toMatch(/\bsearchTranscripts\b/)
    expect(source).toMatch(/\buseLazyWorkspaceObject<PersonRecord>\(/)
    expect(source).toMatch(/\bpersonSummaryForIdFromReadModel\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('person'/)
    expect(source).toMatch(/\bpersonPanelFallbackRecord\b/)
  })

  it('keeps migrated transcript list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/transcriptReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchTranscripts\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryTranscriptListRows\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('transcript'/)
    expect(source).not.toMatch(/\btranscriptPanelFallbackRecord\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('transcript'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<TranscriptRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchTranscripts\s*\(/)
  })

  it('keeps transcript object panel reference controls off full task/project collections', () => {
    const source = readFileSync('src/components/TranscriptObjectPanel.tsx', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\btasks\b/)
    expect(recordsContextDestructure).not.toMatch(/\btaskById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedTasks\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedNotes\b/)
    expect(source).toMatch(/\buseLazyWorkspaceObject<TranscriptRecord>\(/)
    expect(source).toMatch(/\bobjectRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\btranscriptRecordForIdFromReadModel\b/)
    expect(source).toMatch(/\bselectTranscriptPanelModel\b/)
    // References resolve over the whole vault, never against capped reference lists.
    expect(source).toMatch(/\buseObjectReferenceResolution\b/)
    expect(source).not.toMatch(/\b(?:projectReferenceRecords|taskReferenceRecords|projectReferenceNames)\b/)
  })

  it('keeps migrated document list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/sourceReadModelRows.ts',
      'src/app/sourcePanelModel.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchDocuments\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bquerySourceListRows\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('source'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<SourceRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchDocuments\s*\(/)
  })

  it('keeps document object panel project reference controls off full project collections', () => {
    const source = readFileSync('src/components/SourceObjectPanel.tsx', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    // The project reference resolves over the whole vault, never against a capped project list.
    expect(source).toMatch(/\buseObjectReferenceResolution\b/)
    expect(source).not.toMatch(/\b(?:projectReferenceRecords|projectReferenceNames)\b/)
  })

  it('keeps document object panels on lazy object hydration instead of full document collections', () => {
    const source = readFileSync('src/components/SourceObjectPanel.tsx', 'utf8')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\bsourceRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bsourceById\b/)
    expect(source).toMatch(/\buseSchemaObjectPanel\(\{\s*kind: 'source'/)
    expect(source).not.toMatch(/\bsourceRecordForIdFromReadModel\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('source'/)
    expect(source).not.toMatch(/\bsourcePanelFallbackRecord\b/)
  })

  it('keeps document related sections off full task and note collections', () => {
    const source = readFileSync('src/components/SourceObjectPanel.tsx', 'utf8')
    const modelSource = [
      readFileSync('src/app/sourcePanelModel.ts', 'utf8'),
      readFileSync('src/app/sourceLinkedRelatedSections.ts', 'utf8'),
    ].join('\n')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\btasks\b/)
    expect(recordsContextDestructure).not.toMatch(/\bnotes\b/)
    expect(modelSource).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryNoteReadModelRows\b/)
    expect(modelSource).not.toMatch(/\.filter\(\(task\)\s*=>\s*task\.sourceId/)
    expect(modelSource).not.toMatch(/\.filter\(\(note\)\s*=>\s*note\.sourceId/)
  })

  it('keeps migrated paper list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/services/readModel/indexer.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/paperReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchPages\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryPaperListRows\b/)
    expect(source).not.toMatch(/\bobjectRepository\.getSummary\('paper'/)
    expect(source).not.toMatch(/\bpagePanelFallbackRecord\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('paper'/)
    expect(derivedListsSource).not.toMatch(/recordsFromRows<PaperRecord>/)
    expect(derivedListsSource).not.toMatch(/\bsearchPages\s*\(/)
  })

  it('keeps paper object panel related sections on SQL read-model rows', () => {
    const source = readFileSync('src/components/PaperObjectPanel.tsx', 'utf8')
    const modelSource = [
      readFileSync('src/app/paperPanelModel.ts', 'utf8'),
      readFileSync('src/app/sourceLinkedRelatedSections.ts', 'utf8'),
    ].join('\n')
    const recordsContextMatch = source.match(/const\s+\{[\s\S]*?\}\s*=\s*useVaultRecords\(\)/)
    const recordsContextDestructure = recordsContextMatch?.[0] ?? ''

    expect(recordsContextDestructure).not.toMatch(/\bnoteById\b/)
    expect(recordsContextDestructure).not.toMatch(/\btaskById\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojectRecords\b/)
    expect(recordsContextDestructure).not.toMatch(/\bprojects\b/)
    expect(recordsContextDestructure).not.toMatch(/\btasks\b/)
    expect(source).not.toMatch(/\bpageRelatedTaskIds\b/)
    expect(source).not.toMatch(/\bpageRelatedNoteIds\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedTasks\b/)
    expect(source).not.toMatch(/\bfilterAndSortRelatedNotes\b/)
    expect(source).toMatch(/\buseSchemaObjectPanel\(\{\s*kind: 'paper'/)
    expect(source).not.toMatch(/\bpaperRecordForIdFromReadModel\b/)
    expect(modelSource).toMatch(/\bpaperPanelReferenceModel\b/)
    expect(modelSource).toMatch(/\bqueryTaskReadModelRows\b/)
    expect(modelSource).toMatch(/\bqueryNoteReadModelRows\b/)
    expect(modelSource).toMatch(/\bsourcePaperId\b/)
  })

  it('keeps migrated chat list modules off legacy broad-scan APIs', () => {
    const files = [
      'src/services/readModel/queries.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/chatReadModelRows.ts',
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(source).not.toMatch(/\bsearchAll\s*\(/)
    expect(source).not.toMatch(/\bsearchChats\s*\(/)
    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
    expect(source).not.toMatch(/\bqueryChatListRows\b/)
    expect(source).not.toMatch(/\blimit:\s*(1000|5000)\b/)
    expect(derivedListsSource).not.toMatch(/objectSearchProvider\.search\('chat'/)
    expect(derivedListsSource).not.toMatch(/\bsearchChats\s*\(/)
  })

  it('keeps derived list/search inputs independent from full workspace objects', () => {
    const source = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const indexSource = readFileSync('src/services/sqliteIndex.ts', 'utf8')

    expect(source).not.toMatch(/\bworkspaceObjects\b/)
    expect(source).not.toMatch(/\bWorkspaceObject\b/)
    expect(source).not.toMatch(/\bcreateObjectSearchProvider\b/)
    expect(indexSource).not.toMatch(/\blistAllObjects\s*[:(]/)
  })

  it('keeps the task object panel off the full workspace records context', () => {
    const source = readFileSync('src/components/TaskObjectPanel.tsx', 'utf8')

    expect(source).toMatch(/\buseVaultRecordPanelHelpers\b/)
    expect(source).not.toMatch(/\buseVaultRecords\b/)
    expect(source).not.toMatch(/\bworkspaceObjects\b/)
    expect(source).not.toMatch(/\btaskRecords\b/)
  })

  it('keeps the removed object search provider from returning as a fallback layer', () => {
    expect(existsSync('src/services/objectSearchProvider.ts')).toBe(false)
  })

  it('keeps natural-language global search on the shared read-model query boundary', () => {
    // The natural-language list queries live in the kinds' naturalSearch hooks.
    const source = ['src/app/readModelGlobalSearchRows.ts', 'src/app/naturalSearchRowHelpers.ts'].map((file) => readFileSync(file, 'utf8')).join('\n')
    for (const kind of ['task', 'note']) {
      const hook = readFileSync(`src/app/kindHooks/${kind}.ui.tsx`, 'utf8')
      const naturalSearch = hook.slice(hook.indexOf('naturalSearch: () =>'), hook.indexOf('relatedFilterControls: (ctx)'))
      expect(naturalSearch).toMatch(/\bqueryReadModelRows\b/)
      expect(naturalSearch).not.toMatch(/\bquery(Task|Note)ReadModelRows\b/)
    }
    expect(source).not.toMatch(/\bqueryTaskReadModelRows\b/)
    expect(source).not.toMatch(/\bqueryNoteReadModelRows\b/)
  })

  it('keeps app read-model row shims on the shared query dispatch helper', () => {
    const objectShimFiles = [
      'src/app/taskReadModelRows.ts',
      'src/app/noteReadModelRows.ts',
      'src/app/projectReadModelRows.ts',
      'src/app/personReadModelRows.ts',
      'src/app/transcriptReadModelRows.ts',
      'src/app/paperReadModelRows.ts',
      'src/app/sourceReadModelRows.ts',
    ]
    const shimFiles = [...objectShimFiles, 'src/app/chatReadModelRows.ts']
    const objectSource = objectShimFiles.map((file) => readFileSync(file, 'utf8')).join('\n')
    const source = shimFiles.map((file) => readFileSync(file, 'utf8')).join('\n')

    for (const file of objectShimFiles) {
      expect(readFileSync(file, 'utf8')).toMatch(/\bqueryObjectReadModelListRows\b/)
    }
    expect(objectSource).toMatch(/\bObjectReadModelListQueryInput\b/)
    expect(objectSource).toMatch(/\bObjectReadModelListQueryResult\b/)
    expect(objectSource).not.toMatch(/\bimport type \{[^}]*ListFilters\b/)
    expect(objectSource).not.toMatch(/\bimport type \{[^}]*ListQueryInput\b/)
    expect(objectSource).not.toMatch(/\bimport type \{[^}]*ListQueryResult\b/)
    expect(objectSource).not.toMatch(/\binput:\s*\{\s*search\?:\s*string[\s\S]*?limit:\s*number[\s\S]*?\}/)
    expect(readFileSync('src/app/chatReadModelRows.ts', 'utf8')).toMatch(/\bqueryReadModelListRows\b/)
    expect(source).not.toMatch(/\btype\s+\w+ReadModelQuerySource\s*=/)
    expect(source).not.toMatch(/\bconst\s+page\s*=\s*\{\s*limit:\s*input\.limit/)
    expect(objectSource).not.toMatch(/\bdefault(Task|Note|Project|People|Transcript|Page|Source)ListFilters\b/)
    expect(objectSource).not.toMatch(/\bsort:\s*\(\)\s*=>/)
    expect(objectSource).not.toMatch(/\b(task|note|project|transcript|document|paper)RecordForIdFromReadModel\b/)
    expect(objectSource).not.toMatch(/export const \w+_MAIN_LIST_READ_MODEL_LIMIT = \w+/)
    expect(objectSource).not.toMatch(/export const \w+_RELATED_LIST_READ_MODEL_LIMIT = \w+/)
    expect(objectSource).not.toMatch(/export const \w+_REFERENCE_READ_MODEL_LIMIT = \w+/)
    expect(readFileSync('src/app/readModelListRows.ts', 'utf8')).toMatch(/\bREAD_MODEL_MAIN_LIST_LIMIT\b/)
  })

  it('keeps main list search-row conversion on the shared read-model mapper', () => {
    const source = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const readModelBundleSource = readFileSync('src/app/useReadModelListBundle.ts', 'utf8')
    const searchSources = [
      'src/app/useDerivedFilteredLists.ts',
      'src/app/useReadModelListBundle.ts',
      'src/app/readModelGlobalSearchRows.ts',
      'src/app/chatReadModelRows.ts',
      'src/app/slashReferenceResolver.ts',
    ].map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(readModelBundleSource).toMatch(/\bqueryReadModelListRowsWithSearchRows\b/)
    expect(readModelBundleSource).toMatch(/\breadModelListBundle\b/)
    expect(readModelBundleSource).not.toMatch(/\bqueryReadModelListRowsWithSearchRowsAndRecords\b/)
    expect(source).not.toMatch(/\bsearchRowsFromReadModelListRows\b/)
    expect(source).not.toMatch(/\breadModelListResultRows\b/)
    expect(searchSources).not.toMatch(/\.map\(\(row\) => searchRowFromReadModelListRow\(/)
    expect(searchSources).not.toMatch(/\.rows\.map\(\(row\) => searchRowFromReadModelListRow\(/)
    expect(source).not.toMatch(/\btaskSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bnoteSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bprojectSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bpersonSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\btranscriptSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bpaperSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bdocumentSearchRowFromReadModelRow\b/)
    expect(source).not.toMatch(/\bchatSearchRowFromReadModelRow\b/)
  })

  it('keeps object list behavior metadata on the shared runtime config owner', () => {
    expect(existsSync('src/domain/listFilters.ts')).toBe(false)
    expect(existsSync('src/domain/listFilterConfig.ts')).toBe(false)
    expect(existsSync('src/domain/listFilterControlConfig.ts')).toBe(false)

    const listFiltersSource = readFileSync('src/components/useListFilters.ts', 'utf8')
    const filterControlsSource = readFileSync('src/components/ListFilterControls.tsx', 'utf8')
    // The related list controls live in the kinds' relatedFilterControls hooks.
    const relatedControlsSource = ['task', 'note', 'project'].map((kind) => readFileSync(`src/app/kindHooks/${kind}.ui.tsx`, 'utf8')).join('\n')
    const depsBagsSource = readFileSync('src/app/buildAppShellDepsBags.ts', 'utf8')
    const relatedFiltersSource = readFileSync('src/app/relatedListFilters.ts', 'utf8')
    const objectListConfigSource = readFileSync('src/domain/objectListConfig.ts', 'utf8')
    const listBodiesSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const dockListSource = readFileSync('src/components/useDockList.tsx', 'utf8')
    const panelRenderSource = readFileSync('src/app/panelRenderHelpers.tsx', 'utf8')
    const compositesSource = readFileSync('src/app/makeAppShellComposites.ts', 'utf8')
    const derivedListsSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const readModelBundleSource = readFileSync('src/app/useReadModelListBundle.ts', 'utf8')
    const objectReadModelBundleSource = readFileSync('src/app/objectReadModelListBundles.ts', 'utf8')
    const derivedListsHookSource = derivedListsSource.slice(
      markerIndex(derivedListsSource, 'export function useDerivedFilteredLists'),
      undefined,
    )

    expect(listFiltersSource).toMatch(/from '..\/domain\/objectListConfig'/)
    expect(listFiltersSource).toMatch(/\bdefaultObjectListFiltersByKind\b/)
    expect(listFiltersSource).not.toMatch(/\bobjectListFilterOutputAlias\b/)
    expect(listFiltersSource).not.toMatch(/\bobjectListFilterOutputs\b/)
    expect(listFiltersSource).toMatch(/\bobjectListFilterSettersByKind\b/)
    expect(listFiltersSource).toMatch(/\bobjectListFilterActiveChecksByKind\b/)
    expect(listFiltersSource).toMatch(/\bsetObjectListFiltersByKind\b/)
    expect(listFiltersSource).toMatch(/\bsetObjectListFiltersForKind\b/)
    expect(listFiltersSource).not.toMatch(/\b(taskListFilters|setTaskListFilters|taskListFiltersAreActive|noteListFilters|setNoteListFilters|noteListFiltersAreActive|transcriptListFilters|setTranscriptListFilters|transcriptListFiltersAreActive|paperListFilters|setPaperListFilters|paperListFiltersAreActive|sourceListFilters|setSourceListFilters|sourceListFiltersAreActive|peopleListFilters|setPeopleListFilters|peopleListFiltersAreActive|projectListFilters|setProjectListFilters|projectListFiltersAreActive)\b/)
    expect(listFiltersSource).not.toMatch(/\bconst (taskListFilters|transcriptListFilters|paperListFilters|peopleListFilters|projectListFilters|noteListFilters|sourceListFilters) = objectListFiltersByKind\./)
    expect(listFiltersSource).not.toMatch(/\bconst set(Task|Transcript|Page|People|Project|Note|Source)ListFilters = /)
    expect(listFiltersSource).not.toMatch(/\bconst (task|transcript|page|people|project|note|document)ListFiltersAreActive = /)
    expect(listFiltersSource).not.toMatch(/\bset(Task|Transcript|Page|People|Project|Note|Source)ListFilters\(defaultObjectListFilters\('/)
    expect(filterControlsSource).toMatch(/from '..\/domain\/objectListConfig'/)
    expect(filterControlsSource).toMatch(/\bobjectFilterStates\b/)
    expect(filterControlsSource).toMatch(/\bobjectFilterStatesForProps\b/)
    expect(filterControlsSource).toMatch(/\bobjectListFiltersByKind\b/)
    expect(filterControlsSource).toMatch(/\bsetObjectListFiltersForKind\b/)
    expect(filterControlsSource).toMatch(/\bobjectListUsesScopedFilters\b/)
    expect(filterControlsSource).toMatch(/\bglobalSearchKindOptions\b/)
    expect(filterControlsSource).not.toMatch(/\bsidebarSearchKindOptions\b/)
    expect(relatedControlsSource).toMatch(/\brelatedFilterControlEnabled\b/)
    expect(filterControlsSource).not.toMatch(/\bfunction\s+hasControl\b/)
    expect(filterControlsSource).not.toMatch(/\bconst\s+hasControl\b/)
    expect(filterControlsSource).not.toMatch(/\b(taskListFilters|transcriptListFilters|paperListFilters|peopleListFilters|projectListFilters|noteListFilters|sourceListFilters):\s*(TaskListFilters|TranscriptListFilters|PaperListFilters|PeopleListFilters|ProjectListFilters|NoteListFilters|SourceListFilters)\b/)
    expect(filterControlsSource).not.toMatch(/\bset(Task|Transcript|Page|People|Project|Note|Source)ListFilters:\s*Dispatch</)
    expect(filterControlsSource).not.toMatch(/\btranscript:\s*\{\s*filters:\s*transcriptListFilters,\s*set:\s*setTranscriptListFilters\s*\}/)
    expect(filterControlsSource).toMatch(/\bdefaultObjectListFilters\(mainObjectFilterKind\)/)
    expect(relatedControlsSource).toMatch(/\brelatedNoteControlForField\b/)
    expect(relatedControlsSource).toMatch(/\brelatedBooleanPresenceControlForField\b/)
    const mainObjectControlSource = filterControlsSource.slice(
      markerIndex(filterControlsSource, 'const recordedObjectControlsByKind'),
      markerIndex(filterControlsSource, 'const toggleGlobalSearchKind'),
    )
    expect(mainObjectControlSource).toMatch(/\bobjectFilterStates\[config\.kind\]/)
    expect(mainObjectControlSource).toMatch(/\bpeopleFilterState\.filters\b/)
    expect(mainObjectControlSource).toMatch(/\bprojectFilterState\.filters\b/)
    expect(mainObjectControlSource).toMatch(/\bnoteFilterState\.filters\b/)
    expect(mainObjectControlSource).not.toMatch(/\b(transcriptListFilters|paperListFilters|peopleListFilters|projectListFilters|noteListFilters|sourceListFilters)\./)
    expect(mainObjectControlSource).not.toMatch(/\bset(Transcript|Page|People|Project|Note|Source)ListFilters\b/)
    expect(filterControlsSource).not.toMatch(/`note\$\{String\(key\)/)
    expect(filterControlsSource).not.toMatch(/`project\$\{String\(key\)/)
    expect(filterControlsSource).not.toMatch(/\breset:\s*\(\)\s*=>\s*set(Task|Transcript|Page|People|Project|Note|Source)ListFilters\(defaultObjectListFilters\('/)
    expect(depsBagsSource).not.toMatch(/\blistFilterControlObjectProps\b/)
    expect(depsBagsSource).not.toMatch(/\bobjectListFilterOutputAlias\b/)
    expect(compositesSource).not.toMatch(/\blistFilterControlObjectProps\(i\)/)
    expect(compositesSource).toMatch(/\bconst objectListFiltersByKind = i\.objectListFiltersByKind\b/)
    expect(compositesSource).toMatch(/\bsetObjectListFiltersForKind:\s*i\.setObjectListFiltersForKind\b/)
    expect(compositesSource).not.toMatch(/\bobjectListFiltersByKindFromState\b/)
    expect(compositesSource).not.toMatch(/\bi\.projectListFilters\b/)
    expect(compositesSource).not.toMatch(/\bi\.taskListFilters\.mode\b/)
    expect(compositesSource).not.toMatch(/\btranscriptListFilters:\s*i\.transcriptListFilters,\s*setTranscriptListFilters:\s*i\.setTranscriptListFilters\b/)
    expect(compositesSource).not.toMatch(/\bobjectListFiltersByKindFromState\(\{\s*taskListFilters:\s*i\.taskListFilters/)
    expect(objectListConfigSource).toMatch(/\brelatedControlsFor\b/)
    expect(objectListConfigSource).not.toMatch(/\bobjectListFiltersByKindFromState\b/)
    expect(objectListConfigSource).not.toMatch(/\bobjectListFilterOutputAlias\b/)
    expect(objectListConfigSource).not.toMatch(/\blistFilterActivePredicateKey\b/)
    expect(objectListConfigSource).not.toMatch(/return\s*\{\s*task:\s*input\.taskListFilters[\s\S]*project:\s*input\.projectListFilters/)
    expect(objectListConfigSource).toMatch(/\brelatedObjectListEmptyLabel\b/)
    expect(objectListConfigSource).toMatch(/\brelatedObjectListSectionConfigs\b/)
    expect(objectListConfigSource).toMatch(/\brelatedObjectListSectionConfig\b/)
    expect(objectListConfigSource).toMatch(/\bglobalSearchKindOptions\b/)
    expect(objectListConfigSource).toMatch(/\brelatedFilterControlEnabled\b/)
    expect(relatedFiltersSource).not.toMatch(/\brelated(Task|Note|Project)FilterControls\b/)
    expect(relatedFiltersSource).not.toMatch(/\brelatedControlsFor\b/)
    expect(readFileSync('src/app/panelRenderHelpers.tsx', 'utf8')).not.toMatch(/\bdefaultRelatedEmptyLabel\b|No (tasks|notes|transcripts|people|projects|papers|sources) match/)
    expect(listBodiesSource).toMatch(/\bobjectListEmptyLabel\b/)
    expect(listBodiesSource).toMatch(/\bobjectListFiltersByKindAreActive\b/)
    expect(listBodiesSource).toMatch(/\bobjectListSectionIsKind\b/)
    expect(listBodiesSource).toMatch(/\btaskListPanelContext\b/)
    expect(listBodiesSource).toMatch(/\blistControlOptionsForPanel\b/)
    expect(listBodiesSource).toMatch(/\bmainListPaginationKeyForPanel\b/)
    expect(listBodiesSource).toMatch(/\blistSelectionToggleForPanel\b/)
    expect(listBodiesSource).toMatch(/\brenderTaskPlanningGroups\b/)
    expect(listBodiesSource).toMatch(/\brenderMainDockList\b/)
    expect(listBodiesSource).toMatch(/\bobjectListKindForSection\b/)
    expect(listBodiesSource).toMatch(/\blistItemsOfKind\(kind\)/)
    expect(dockListSource).toMatch(/\bobjectListFiltersByKind\b/)
    expect(dockListSource).toMatch(/\bobjectListKindForSection\b/)
    expect(dockListSource).not.toMatch(/\b(taskListFilters|transcriptListFilters|paperListFilters|peopleListFilters|projectListFilters|noteListFilters):\s*unknown\b/)
    expect(dockListSource).not.toMatch(/\bJSON\.stringify\((taskListFilters|transcriptListFilters|paperListFilters|peopleListFilters|projectListFilters|noteListFilters)\)/)
    expect(panelRenderSource).toMatch(/\bobjectListFiltersAreActive\b/)
    expect(panelRenderSource).toMatch(/\bobjectListFiltersByKind\b/)
    expect(panelRenderSource).not.toMatch(/\blistFilterActivePredicateKey\b/)
    expect(panelRenderSource).toMatch(/\brelatedObjectListSectionConfig\b/)
    expect(panelRenderSource).not.toMatch(/defaultHeading:\s*'(Tasks|Notes|Projects|Transcripts)'/)
    expect(panelRenderSource).not.toMatch(/filterLabel:\s*'Filter (tasks|notes|projects|transcripts)'/)
    expect(panelRenderSource).not.toMatch(/\blistFiltersAreActiveByKind\b/)
    expect(panelRenderSource).not.toMatch(/\b(task|note|transcript|paper|document|person|project):\s*deps\.(taskListFiltersAreActive|noteListFiltersAreActive|transcriptListFiltersAreActive|paperListFiltersAreActive|sourceListFiltersAreActive|peopleListFiltersAreActive|projectListFiltersAreActive)\b/)
    expect(listBodiesSource).not.toMatch(/panel\.section === 'tasks'\s*\?/)
    expect(listBodiesSource).not.toMatch(/\b(panel\.section|section)\s*={2,3}\s*'tasks'/)
    expect(listBodiesSource).not.toMatch(/\b(panel\.section|section)\s*!={1,2}\s*'tasks'/)
    expect(listBodiesSource).not.toMatch(/\b(section|panel\.section) === '(tasks|notes|transcripts|people|projects|pages|sources)'\)\s*return deps\.(taskListFiltersAreActive|noteListFiltersAreActive|transcriptListFiltersAreActive|peopleListFiltersAreActive|projectListFiltersAreActive|paperListFiltersAreActive|sourceListFiltersAreActive)\(/)
    expect(listBodiesSource).not.toMatch(/\bif\s*\(section === '(tasks|notes|people|projects|transcripts|pages|sources)'\)\s*return/)
    expect(listBodiesSource).not.toMatch(/\bSECTION_EMPTY_LABELS\b/)
    expect(compositesSource).toMatch(/\bobjectListKindForSection\b/)
    expect(compositesSource).not.toMatch(/section === 'notes'\)\s*return hasReadModelRows\(i\.workspaceIndex,\s*'note'/)
    expect(derivedListsSource).toMatch(/\breadModelGlobalSearchKindsFromFilters\b/)
    expect(derivedListsSource).not.toMatch(/\breadModelListQueryKinds\b/)
    expect(derivedListsSource).toMatch(/\bobjectListSearchValuesByKind\b/)
    expect(derivedListsSource).toMatch(/\bobjectListFiltersByKind\b/)
    expect(derivedListsSource).not.toMatch(/\bobjectListFiltersByKindFromState\b/)
    expect(derivedListsSource).toMatch(/\breadModelListOptionOutputs\b/)
    expect(derivedListsSource).not.toMatch(/\btaskReadModelFilterOptions\b/)
    expect(derivedListsSource).not.toMatch(/\breadModelReferenceOptionsForKinds\b/)
    expect(derivedListsSource).toMatch(/\bbundledObjectReadModelListRows\b/)
    expect(derivedListsSource).toMatch(/\bbundledObjectReadModelListFilters\b/)
    expect(derivedListsSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(derivedListsSource).not.toMatch(/\bbundledReadModelObjectListKinds\b/)
    expect(derivedListsSource).not.toMatch(/const filtersByKind = \{\s*note: noteListFilters/)
    expect(derivedListsSource).not.toMatch(/\bobjectListFiltersByKindFromState\(\{\s*taskListFilters/)
    expect(objectReadModelBundleSource).toMatch(/\bbundledReadModelObjectListKinds\b/)
    expect(objectReadModelBundleSource).toMatch(/\breadModelListBundle\b/)
    expect(objectReadModelBundleSource).toMatch(/\bqueryObjectReadModelListRows\b/)
    expect(objectReadModelBundleSource).toMatch(/\bbundledObjectReadModelListFilters\b/)
    expect(objectReadModelBundleSource).toMatch(/\bpagedObjectReadModelListRows\b/)
    expect(objectReadModelBundleSource).not.toMatch(/\bbundledObjectReadModelListQueries\b/)
    expect(objectReadModelBundleSource).not.toMatch(/\bquery(Note|Person|Project|Transcript|Paper|Source)ReadModelRows\b/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredNoteListRows:\s*rows\.note/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredPersonListRows:\s*rows\.person/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredProjectListRows:\s*rows\.project/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredTranscriptListRows:\s*rows\.transcript/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredPaperListRows:\s*rows\.paper/)
    expect(objectReadModelBundleSource).not.toMatch(/filteredSourceListRows:\s*rows\.source/)
    expect(derivedListsSource).not.toMatch(/\bobjectListSearchValueForKind\b/)
    expect(derivedListsHookSource).not.toMatch(/search:\s*objectListSearch\.(task|note|person|project|transcript|paper|document)/)
    expect(readFileSync('src/app/readModelListRows.ts', 'utf8')).toMatch(/\bmainObjectListQueryInput\b/)
    expect(derivedListsSource).toMatch(/\breadModelListBundle\b/)
    // READ-5: a list's unavailable or loading state comes from readModelListAvailability, not a separate error query.
    expect(derivedListsSource).not.toMatch(/\breadModelListError\b/)
    expect(derivedListsHookSource).not.toMatch(/\bconst\s+taskReadModelBundle\b/)
    expect(derivedListsHookSource).not.toMatch(/\bfilteredProjectNames\b/)
    expect(derivedListsHookSource).not.toMatch(/\bbundledReadModelObjectListQueries\b/)
    expect(derivedListsHookSource).not.toMatch(/\breadModelListBundle\('(note|person|project|transcript|paper|document)'/)
    expect(readModelBundleSource).not.toMatch(/\bexport function useReadModelListBundle\b/)
    expect(readModelBundleSource).not.toMatch(/\bexport function useReadModelListError\b/)
    expect(derivedListsSource).not.toMatch(/\buseReadModelListBundleWithRecords\b/)
    expect(derivedListsSource).not.toMatch(/from '.\/readModelSearchRows'/)
    expect(derivedListsSource).not.toMatch(/\bquery(Note|Project|Person|Transcript|Source|Paper)ReadModelRows\b/)
    expect(derivedListsHookSource).not.toMatch(/\bconst\s+filtered(Note|Person|Project|Transcript|Paper|Source)ReadModelRows\b/)
    expect(readModelBundleSource).toMatch(/\bqueryReadModelListRowsWithSearchRows\b/)
    expect(readModelBundleSource).not.toMatch(/\bqueryReadModelListRowsWithSearchRowsAndRecords\b/)
    expect(derivedListsSource).not.toMatch(/\bbuildDerivedObjectListOutputs\b/)
    expect(derivedListsSource).not.toMatch(/\bbuildDerivedListOptionOutputs\b/)
    expect(derivedListsSource).toMatch(/\bbuildDerivedProjectListState\b/)
    expect(derivedListsSource).toMatch(/\breadModelSqlTableNames\b/)
    // Chat results come from the chats list panel's own read-model query (each instance its own search, APP-2).
    expect(derivedListsSource).not.toMatch(/\bchatSearchResultsFromReadModelRows\b/)
    expect(derivedListsSource).not.toMatch(/sqlite_master/)
    expect(derivedListsSource).not.toMatch(/\bchatSearchResultFromReadModelRow\b/)
    expect(derivedListsHookSource).not.toMatch(/\bbuildRelationshipCountIndex\b/)
    expect(derivedListsHookSource).not.toMatch(/\bcomputeHierarchicalProjects\b/)
    expect(derivedListsHookSource).not.toMatch(/\bhierarchicalProjectListRows\b/)
    expect(derivedListsSource).not.toMatch(/\breadModelRecordsFromRows\b/)
    expect(derivedListsHookSource).not.toMatch(/\bconst searched(Tasks|Notes|ProjectRecords|PeopleRecords|Transcripts)\b/)
    expect(derivedListsHookSource).not.toMatch(/\bconst filtered(Tasks|Notes|ProjectRecords|PeopleRecords|Transcripts|Pages|Sources)\b/)
    expect(derivedListsSource).not.toMatch(/\?\.\s*rows\s*\?\?\s*\[\]/)
    expect(derivedListsSource).not.toMatch(/filtered\w+ReadModelRows\.map\(\w+RecordFromReadModelRow\)/)
    expect(derivedListsSource).not.toMatch(/workspaceSearch\.(tasks|notes|people|projects|transcripts|pages|sources)/)
    expect(derivedListsSource).not.toMatch(/\['person', 'project', 'task', 'note', 'transcript', 'paper', 'source', 'chat'\]/)
    const derivedProjectListStateSource = readFileSync('src/app/derivedProjectListState.ts', 'utf8')
    // The project list hierarchy comes from its read-model rows, never from loaded project records.
    expect(derivedProjectListStateSource).toMatch(/\bhierarchicalProjectListRows\b/)
    expect(derivedProjectListStateSource).not.toMatch(/\bprojectRecords\b/)
  })

  it('keeps migrated main list existence checks on read-model row inputs', () => {
    const compositesSource = readFileSync('src/app/makeAppShellComposites.ts', 'utf8')
    const listBodiesSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')

    expect(compositesSource).toMatch(/\bhasReadModelRows\b/)
    expect(compositesSource).toMatch(/\bobjectListKindForSection\b/)
    expect(compositesSource).toMatch(/hasReadModelRows\(i\.sessionView,\s*objectKind/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'note'/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'person'/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'project'/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'transcript'/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'paper'/)
    expect(compositesSource).not.toMatch(/hasReadModelRows\(i\.(?:readModelView|sessionView),\s*'source'/)
    expect(compositesSource).not.toMatch(/noteById\.size\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/personRecords\.length\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/projectRecords\.length\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/transcriptRecords\.length\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/paperRecords\.length\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/sourceRecords\.length\s*>\s*0\s*\|\|/)
    expect(compositesSource).not.toMatch(/\bfiltered(Notes|People|ProjectRecords|Transcripts|Pages|Sources):/)
    expect(listBodiesSource).not.toMatch(/\bfiltered(Notes|People|ProjectRecords|Transcripts|Pages|Sources):/)
  })

  it('keeps global search result rendering on SQL row data instead of broad object maps', () => {
    const source = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    const start = markerIndex(source, 'function searchResultDockItem')
    const end = markerIndex(source, 'function listPanelItemsForSection')
    const searchRendererSource = source.slice(start, end)
    const titleStart = markerIndex(metaSource, 'export function searchResultRowTitle')
    const metaEnd = markerIndex(metaSource, 'export function noteListMetaItems')
    const searchMetaSource = metaSource.slice(titleStart, metaEnd)

    expect(searchRendererSource).toMatch(/\bsearchResultRowTitle\(row\)/)
    expect(searchRendererSource).toMatch(/\bsearchResultRowMeta\(row\)/)
    expect(searchMetaSource).toMatch(/\bsearchResultTitleLabelForKind\(row\)/)
    expect(searchMetaSource).toMatch(/\bsearchResultMetaLabelForKind\(row\)/)
    expect(searchMetaSource).not.toMatch(/\bsearchResultTitleConfigs\[row\.kind\]/)
    expect(searchMetaSource).not.toMatch(/\bsearchResultMetaConfigs\[row\.kind\]/)
    expect(searchMetaSource).not.toMatch(/\bsearchResultTitleLabel\(row,\s*titleConfig\)/)
    expect(searchMetaSource).not.toMatch(/\bidTitleFallback\s*&&/)
    expect(searchMetaSource).not.toMatch(/\brow\.kind === 'transcript'/)
    expect(searchMetaSource).not.toMatch(/\brow\.kind === 'paper'/)
    expect(searchRendererSource).not.toMatch(/\brow\.kind === 'transcript'/)
    expect(searchRendererSource).not.toMatch(/\brow\.kind === 'paper'/)
    expect(searchRendererSource).not.toMatch(/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$/)
    expect(searchRendererSource).not.toMatch(/\b(taskById|noteById|projectById|transcriptById|paperById|sourceById)\b/)
    expect(searchRendererSource).not.toMatch(/\b(taskDockItem|noteDockItem|projectDockItem|transcriptDockItem|paperDockItem|sourceDockItem|personDockItemForName)\b/)
  })

  it('keeps search result dock rendering out of the domain dock helper', () => {
    const source = readFileSync('src/components/dockItem.tsx', 'utf8')

    expect(source).not.toMatch(/\bexport interface SearchResultDockItemDeps\b/)
    expect(source).not.toMatch(/\bexport function searchResultDockItem\b/)
    expect(source).not.toMatch(/\bsidebarSingularLabelForSearchKind\b/)
  })

  it('keeps the migrated notes main list on note read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(derivedSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(readFileSync('src/app/kindHooks/note.ui.tsx', 'utf8')).toMatch(/\browDockItem: /)
    expect(listSource).toMatch(/deps\.rows\[kind\]\.map/)
    expect(listSource).not.toMatch(/filteredNotes\.map/)
  })

  it('keeps the migrated people main list on person read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(derivedSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(readFileSync('src/app/kindHooks/person.ui.ts', 'utf8')).toMatch(/\browDockItem: /)
    expect(readFileSync('src/app/kindHooks/person.ui.ts', 'utf8')).toMatch(/\bpersonListRowMetaItems\b/)
    expect(listSource).toMatch(/deps\.rows\[kind\]\.map/)
    expect(listSource).not.toMatch(/filteredPeople\.map/)
    expect(listSource).not.toMatch(/\bpersonDockItemForName\b/)
    expect(listSource).not.toMatch(/\bpersonListMeta\b/)
    expect(listSource).not.toMatch(/\bpersonRecords:\s*PersonRecord\[\]/)
    expect(listSource).not.toMatch(/\bcountLabel\(/)

    const dockItemSource = readFileSync('src/components/dockItem.tsx', 'utf8')
    expect(dockItemSource).not.toMatch(/\bpersonDockItemForName\b/)
    expect(dockItemSource).not.toMatch(/\bPersonDockItemForNameDeps\b/)

    const metaSource = readFileSync('src/app/listMetaBuilders.tsx', 'utf8')
    expect(metaSource).not.toMatch(/\bexport function personListMeta\b/)
    expect(metaSource).not.toMatch(/\bexport function personListMetaItems\b/)
  })

  it('keeps the migrated projects main list on project read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')
    const dockItemSource = readFileSync('src/components/dockItem.tsx', 'utf8')

    expect(derivedSource).toMatch(/\bobjectReadModelListRows\.project\b/)
    expect(derivedSource).toMatch(/\bhierarchicalProjectListRows\b/)
    expect(readFileSync('src/app/projectReadModelRows.ts', 'utf8')).not.toMatch(/\bhierarchicalProjectListRows\b/)
    expect(readFileSync('src/app/kindHooks/project.ui.tsx', 'utf8')).toMatch(/\browDockItem: /)
    expect(readFileSync('src/app/kindHooks/project.ui.tsx', 'utf8')).toMatch(/\brows\.map\(/)
    expect(readFileSync('src/app/kindHooks/project.ui.tsx', 'utf8')).toMatch(/visibleProjectTreeRows\(/)
    expect(listSource).not.toMatch(/\bprojectDockItemHierarchical\b/)
    expect(dockItemSource).not.toMatch(/\bprojectDockItemHierarchical\b/)
    expect(dockItemSource).not.toMatch(/\bProjectDockItemHierarchicalDeps\b/)
    expect(listSource).not.toMatch(/filteredProjectRecords\.map/)
    expect(listSource).not.toMatch(/hierarchicalProjects\.map/)
  })

  it('keeps the migrated transcripts main list on transcript read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(derivedSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(readFileSync('src/app/kindHooks/transcript.ui.ts', 'utf8')).toMatch(/\browDockItem: /)
    expect(listSource).toMatch(/deps\.rows\[kind\]\.map/)
    expect(listSource).not.toMatch(/filteredTranscripts\.map/)
  })

  it('keeps the migrated pages main list on paper read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(derivedSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(readFileSync('src/app/kindHooks/paper.ui.ts', 'utf8')).toMatch(/\browDockItem: /)
    expect(listSource).toMatch(/deps\.rows\[kind\]\.map/)
    expect(listSource).not.toMatch(/filteredPages\.map/)
  })

  it('keeps the migrated sources main list on document read-model rows', () => {
    const listSource = readFileSync('src/app/listPanelBodies.tsx', 'utf8')
    const derivedSource = readFileSync('src/app/useDerivedFilteredLists.ts', 'utf8')

    expect(derivedSource).toMatch(/\brows: objectReadModelListRows\b/)
    expect(readFileSync('src/app/kindHooks/source.ui.ts', 'utf8')).toMatch(/\browDockItem: /)
    expect(listSource).toMatch(/deps\.rows\[kind\]\.map/)
    expect(listSource).not.toMatch(/filteredDocuments\.map/)
  })

  it('keeps vault boot index fast paths off full object hydration', () => {
    const source = readFileSync('src/app/useVaultBoot.ts', 'utf8')

    expect(source).not.toMatch(/\blistAllObjects\s*\(/)
  })

  it('keeps app tests off legacy listMarkdown/readFile fixture materialization', () => {
    const appTestFiles = [
      'src/test/testVaultFactory.ts',
      'src/tests/app-shell.test.tsx',
      'src/tests/chat.ui.test.tsx',
      'src/tests/app-shell-tabs.test.tsx',
      'src/tests/chat-session.test.tsx',
      'src/tests/object-workflows.test.tsx',
      'src/tests/object-workflows-2.test.tsx',
      'src/tests/object-workflows-3.test.tsx',
      'src/tests/object-workflows-4.test.tsx',
      'src/tests/object-workflows-notes.test.tsx',
      'src/tests/object-workflows-tasks.test.tsx',
      'src/tests/object-workflows-search.test.tsx',
      'src/tests/object-workflows-links.test.tsx',
      'src/tests/object-workflows-references.test.tsx',
      'src/tests/object-workflows-tabs.test.tsx',
      'src/tests/object-workflows-dictation.test.tsx',
      'src/tests/object-workflows-live-transcript.test.tsx',
      'src/tests/object-workflowsShared.ts',
      'src/tests/object-workflows-2Shared.ts',
      'src/tests/object-workflows-3Shared.ts',
      'src/tests/object-workflows-4Shared.ts',
      'src/tests/objectWorkflowTestHelpers.tsx',
    ]
    const source = appTestFiles.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(source).not.toMatch(/\blistMarkdown\.mockResolvedValue\b/)
    expect(source).not.toMatch(/\bmaterializeLegacyFixtureFiles\b/)
    expect(source).not.toMatch(/\bfunction\s+markdownEntry\b/)
  })
})

// READ-4: SQL against the vault index lives in src/services/readModel/ or
// src/services/sqliteIndex.ts. Exempt: the developer SQL console
// (src/components/useSqlQuery.ts), whose job is running the SQL the user types.
describe('index SQL stays behind the read-model owner (READ-4)', () => {
  const sqlOwnerExempt = new Set(['src/components/useSqlQuery.ts'])
  const sqlText = /['"`]\s*(select\s[^'"`]*\sfrom\s|insert\s+into\s|delete\s+from\s|update\s+[\w"]+\s+set\s|create\s+(table|index)\s|alter\s+table\s)/iu

  it('no app, component, domain or feature module builds SQL text', () => {
    const offenders = ['src/app', 'src/components', 'src/domain', 'src/learn', 'src/eval', 'src/platform']
      .flatMap((directory) => sourceFilesUnder(directory))
      .filter((path) => !sqlOwnerExempt.has(path))
      .filter((path) => sqlText.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})

// READ-4 vault scoping: one device index holds every vault's rows (src/services/readModel/vaultScope.ts).
// Index modules are written against `SqlConnection`; a read scopes its vaults through the one
// helper `vaultScopeSql`, joined tables follow with `sameVaultSql`; no SQL function exists.
// The executed-SQL half of this guard is src/services/readModel/vaultIsolation.test.ts.
describe('index SQL is written against SqlConnection and scoped to vaults (READ-4)', () => {
  const indexModules = [...sourceFilesUnder('src/services/readModel'), 'src/services/sqliteIndex.ts']
  // Reads of the SQLite catalog only (no indexed table), or the backends themselves.
  const scopeExempt: Record<string, string> = {
    'src/services/readModel/sqlConnection.ts': 'the connection interface: catalog helpers (sqlite_master, table_info)',
    'src/services/readModel/nodeSqliteConnection.ts': 'the node:sqlite backend',
    'src/services/readModel/sqlConsole.ts': 'the developer SQL console runs the SQL the user typed (arbitrary, READ-4 exempt)',
    'src/services/readModel/sqlInList.ts': 'the id-list owner (PF3) runs the statement its caller built, already scoped through vaultScopeSql',
  }

  it('has no sql.js anywhere: every index runs on a native SQLite (READ-6)', () => {
    // node:sqlite in the desktop's service and the tests, the system SQLite under the iOS owner.
    const code = [...sourceFilesUnder('src'), ...sourceFilesUnder('electron'), ...(readdirSync('scripts', { recursive: true }) as string[]).filter((path) => /\.m?[jt]s$/u.test(path)).map((path) => `scripts/${path.split(sep).join('/')}`), ...sourceFilesUnder('tests'),
      'vite.config.ts', 'vite.mobile.config.ts', 'electron.vite.config.ts', 'vitest.config.ts']
      .filter((path) => existsSync(path) && path !== 'src/services/readModel/noBroadScanGuards.test.ts')
      .filter((path) => /from ['"]sql\.js['"]|import\(['"]sql\.js['"]\)|sql-wasm|sqlJsConnection|sqlJsRuntime/u.test(readFileSync(path, 'utf8')))
    expect(code).toEqual([])
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    expect(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((name) => /sql\.js|emscripten/u.test(name))).toEqual([])
    expect(readFileSync('swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift', 'utf8')).not.toMatch(/sql-wasm|initSqlJs/u)
  })

  it('keeps the device index service free of SQL: it runs the read-model owner\'s functions (READ-4, READ-6)', () => {
    const serviceModules = [...sourceFilesUnder('electron/indexService'), 'electron/indexServiceHost.ts']
    const sqlText = serviceModules.flatMap((path) => readFileSync(path, 'utf8').split('\n')
      .map((line, number) => ({ line, number }))
      .filter(({ line }) => /['"`]\s*(?:select\b[^'"`]*\bfrom\b|insert\s+(?:or\s+\w+\s+)?into\b|update\s+\S+\s+set\b|delete\s+from\b|pragma\s+\w|(?:create|drop)\s+(?:table|index|view|virtual|unique)\b|begin(?:\s+(?:deferred|immediate|exclusive))?\s*['"`])/iu.test(line) || /\bnew DatabaseSync\(/u.test(line))
      .map(({ number }) => `${path}:${number + 1}`))
    expect(sqlText).toEqual([])
  })

  it('registers no application SQL function (a native index backend has no JS callbacks)', () => {
    const source = indexModules.map((path) => readFileSync(path, 'utf8')).join('\n')
    expect(source).not.toMatch(/\bcreate_function\b|\bpoutine_fold\b|\bfunction\s*\(\s*['"]/u)
  })

  it('scopes every index read through vaultScopeSql, never a hand-written vault_id filter', () => {
    const handWritten = indexModules.flatMap((path) => readFileSync(path, 'utf8').split('\n')
      .map((line, number) => ({ line, number }))
      .filter(({ line }) => /\b(select|with)\b/iu.test(line) && /"?vault_id"?\s*(=|\bIN\b)\s*\(?\s*\?/iu.test(line))
      .map(({ number }) => `${path}:${number + 1}`))
    expect(handWritten).toEqual([])
    const readersWithoutScope = indexModules
      .filter((path) => !(path in scopeExempt))
      .filter((path) => /\b(conn|db)\.(all|get)\(/u.test(readFileSync(path, 'utf8')))
      .filter((path) => !/\bvaultScopeSql\(/u.test(readFileSync(path, 'utf8')))
    expect(readersWithoutScope).toEqual([])
  })
})

// READ-1 bounded operations: no read-model operation may read a whole vault table into a
// result. Every registered operation (src/services/readModel/client/ops.ts) runs over a seeded
// index with sample arguments (the map below must name every operation, so a new one is
// checked too); each SELECT it executes is planned with EXPLAIN QUERY PLAN, and a statement
// that walks a vault table whole — a SCAN, or a SEARCH constrained only by the vault and
// two-valued columns — with no LIMIT fails, unless its operation is on the short reviewed
// allowlist with the reason it must read every row.
describe('READ-1 guard: every read-model operation is bounded', () => {
  type OpSamples = { [N in ReadModelOpName]: ReadonlyArray<ReadModelOpArgs<N>> }
  const page = { limit: 50, offset: 0 }
  const samples: OpSamples = {
    listRows: [{ input: { kind: 'task', page } }, { input: { kind: 'person', page, search: 'riley' } }],
    listFilterOptions: [{ kind: 'task' }],
    aggregateRollup: [{ input: { kind: 'task', page }, op: { op: 'group-by', field: 'status' } }],
    globalSearchRows: [{ query: 'riley' }, { query: '', options: { sort: 'updated', direction: 'desc', limit: 20 } }],
    globalSearchRowsByIds: [{ kind: 'task', ids: ['task_0'] }],
    objectLinksTo: [{ toId: 'task_0' }],
    objectLinksFrom: [{ fromId: 'note_0' }],
    noteBacklinks: [{ toId: 'task_0' }],
    objectReferrers: [{ ids: ['person_0'] }],
    deleteBlockingRefs: [{ ids: ['person_0'] }],
    recurringChainMembers: [{ rootId: 'task_0' }],
    personIdsForEmail: [{ email: 'p0@example.test' }],
    personTrackerAccounts: [{ prefix: 'jira:' }],
    peopleWithEmails: [{ emails: ['p0@example.test', 'p1@example.test'] }],
    personRedirects: [{ ids: ['person_old0'] }],
    staleMergedPersonIds: [{ limit: 100 }],
    personMergedReferrerCount: [{ personId: 'person_0' }],
    personNameMatches: [{ query: 'Riley Chen' }, { query: 'riley' }, { query: 'Ri' }, { query: 'Rilye' }, { query: 'xavier quentin' }],
    personCandidatesByIds: [{ ids: ['person_0', 'person_1'] }],
    personFullNameHolders: [{ names: ['Riley Chen'] }],
    peopleMentionedIn: [{ text: 'ask Riley and p3@example.test', limit: 26 }],
    personContextPage: [{ limit: 51 }],
    personRoster: [{}],
    personTextResolution: [{ text: 'Riley Chen', currentUserId: 'person_0' }, { text: 'riley', currentUserId: '' }, { text: 'Ri', currentUserId: '' }, { text: 'Rilye', currentUserId: '' }, { text: 'p0@example.test', currentUserId: '' }, { text: 'person_old0', currentUserId: '' }, { text: 'me', currentUserId: 'person_0' }],
    objectIdsWithTitle: [{ kind: 'task', title: 'Task 0' }],
    objectTitleCandidates: [{ kind: 'task' }, { kind: 'task', limit: 5 }, { kind: 'task', limit: 100000 }],
    objectTitleMatches: [{ kind: 'task', query: 'Task 0' }, { kind: 'task', query: 'tsak' }, { kind: 'note', query: 'Note 1' }, { kind: 'person', query: 'Riley Chen' }, { kind: 'task', query: 'ta' }, { kind: 'chat', query: 'beta chat' }],
    existingObjectIds: [{ kind: 'task', ids: ['task_0', 'task_x'] }],
    objectIdsWithColumnContaining: [{ kind: 'note', column: 'body', text: 'Note' }],
    fileLinkers: [{ paths: ['note/assets/note_0/pic.png', 'Assets/X.png'] }, { paths: [] }],
    objectColumnValues: [{ kind: 'task', ids: ['task_0'], columns: ['name'] }],
    objectIdsWithColumnValue: [{ kind: 'task', column: 'name', values: ['Task 0'] }],
    maxColumnValue: [{ kind: 'task', column: 'sequence', where: { projectId: 'project_0' } }],
    objectAncestorIds: [{ kind: 'task', id: 'task_1' }],
    objectDescendantIds: [{ kind: 'task', id: 'task_0' }],
    objectSubtreeHeight: [{ kind: 'task', id: 'task_0' }],
    calendarRows: [{ from: '2026-06-29', to: '2026-08-09', fromInstant: '2026-06-29T04:00:00.000Z', toInstant: '2026-08-10T04:00:00.000Z', search: '', kinds: [{ kind: 'task', filters: { archive: 'active', status: 'notDone' } }, { kind: 'note', filters: { archive: 'active' } }, { kind: 'transcript', filters: { archive: 'active' } }, { kind: 'paper', filters: { archive: 'active' } }] }, { from: '2026-07-06', to: '2026-07-06', fromInstant: '2026-07-06T04:00:00.000Z', toInstant: '2026-07-07T04:00:00.000Z', search: 'task', kinds: [{ kind: 'task' }] }],
    recurringChainHeads: [{ today: '2026-07-06' }, { today: '2026-07-06', afterId: 'task_0', limit: 50 }],
    recurringOccurrenceTaken: [{ rootId: 'task_0', date: '2026-07-07' }],
    teamMemberIds: [{ teamId: 'team_0' }],
    teamIdsForPerson: [{ personId: 'person_0' }],
    teamSubteamEdges: [{}],
    tagSuggestions: [{ prefix: 'ho', limit: 8 }, { prefix: '', limit: 8 }],
    pendingEmbeddingTargets: [{ model: 'model' }],
    objectEmbeddingStats: [{ model: 'model' }],
    semanticSearchRows: [{ model: 'model', queryVector: [1, 0] }],
    indexedVaultCommit: [{}],
    persistedObjectIds: [{}],
    objectIdsForKind: [{ kind: 'task' }],
    indexTableCounts: [{}],
    indexTableNames: [{}],
    countRowsWhereEquals: [{ table: 'task', column: 'name', value: 'Task 0' }],
    statusSnapshot: [{}],
    validateObjects: [{ kinds: ['task'] }],
    sqlConsole: [{ sql: 'SELECT 1' }],
  }
  // The operations that must read every row of a table, and why. Keep it short: a new entry
  // needs a reason a reviewer accepts, and name matching, lists, search, pickers, labels and
  // counts never belong here.
  const wholeTableReads: Partial<Record<ReadModelOpName, string>> = {
    personRoster: 'every person, for the task-eval prompts\' roster only (subscribed while an eval panel is open; a scheduled run reads it once per prompt)',
    personTrackerAccounts: 'the tracker mirror\'s per-run account map of one tracker site',
    teamSubteamEdges: 'the team graph for the mirror and team pickers (one edge row per sub-team)',
    teamMemberIds: 'team membership through the recursive team_member_closure view, computed over the (few) team rows per read',
    teamIdsForPerson: 'team membership through the recursive team_member_closure view, computed over the (few) team rows per read',
    listFilterOptions: 'filter menus: the distinct values a kind\'s filter columns hold (assignees, teams, projects)',
    objectEmbeddingStats: 'the semantic-search embedding pipeline\'s coverage counts over every object and vector',
    persistedObjectIds: 'index metadata: every indexed id, for the boot\'s stale-object check',
    objectIdsForKind: 'index metadata: every id of one kind, for local integrity and reindex checks',
    statusSnapshot: 'index metadata: the status panel\'s counts',
    sqlConsole: 'the developer SQL console runs the SQL the user typed (READ-4 exempt)',
  }

  /** Columns whose equality does not narrow a read (the vault, two-valued flags, a key-kind tag). */
  const unselectiveColumns = new Set(['vault_id', 'archived', 'pinned', 'favorite', 'kind'])

  function aliasTables(sql: string, tables: ReadonlySet<string>) {
    const aliases = new Map<string, string>()
    for (const match of sql.matchAll(/\b(?:FROM|JOIN)\s+"?(\w+)"?(?:\s+(?:AS\s+)?(\w+))?/giu)) {
      if (!tables.has(at(match, 1))) continue
      aliases.set(at(match, 1), at(match, 1))
      if (match[2] && !/^(WHERE|ON|JOIN|LEFT|INNER|CROSS|GROUP|ORDER|LIMIT|UNION|USING|AND|OR)$/iu.test(match[2])) aliases.set(match[2], at(match, 1))
    }
    return aliases
  }

  /** One aggregate row (`SELECT COUNT(…)`, `MAX(…)`, … with no GROUP BY): it returns no table rows. */
  const singleRowAggregate = (sql: string) => /^\s*SELECT\s+(?:COUNT|MAX|MIN|SUM|TOTAL|AVG)\s*\(/iu.test(sql) && !/\bGROUP\s+BY\b/iu.test(sql)

  /** The largest LIMIT any bounded read may carry; an operation needing more is listed in `limitCapExceptions` with why. */
  const limitCap = 200
  const limitCapExceptions: Partial<Record<ReadModelOpName, { max: number; reason: string }>> = {
    personNameMatches: { max: 2000, reason: 'the fuzzy step scans at most personFuzzyTokenScanLimit trigram-matched name tokens (best sharers first) before measuring edit distance' },
    personTextResolution: { max: 2000, reason: 'resolves a name through personNameMatches: the same bounded trigram token scan' },
    semanticSearchRows: { max: 50_000, reason: 'brute-force cosine over at most semanticSearchVectorCap stored vectors (PF6): one scan of the model\'s chunk vectors, an ANN index is Tier 3' },
    calendarRows: { max: 1001, reason: 'a six-week calendar grid\'s id and date pairs per kind (calendarRowsKindLimit + 1 to tell a truncated kind)' },
    objectDescendantIds: { max: 10_000, reason: 'a task or project subtree walk (defaultDescendantLimit) for archive/move/delete of a whole subtree: the caller needs every descendant, the cap only stops a runaway cycle' },
  }

  /** `sql` with string literals blanked, so quotes and parentheses inside them are not read as SQL. */
  const blankLiterals = (sql: string) => sql.replace(/'(?:[^']|'')*'/gu, (literal) => `'${'x'.repeat(literal.length - 2)}'`)

  type SqlBlock = { start: number; end: number; aliases: Map<string, string>; limit: { text: string; value: number | null } | null }

  /**
   * Every SELECT in `sql`: the statement itself and each parenthesised sub-select (FROM-subquery,
   * scalar or EXISTS subquery, CTE body), with the table aliases it declares itself and its own
   * LIMIT (literal, or a `?` resolved from `params`; `value` is null when it is neither).
   */
  function sqlBlocks(sql: string, params: readonly SqlParam[], tables: ReadonlySet<string>): SqlBlock[] {
    const masked = blankLiterals(sql)
    const ranges: Array<{ start: number; end: number }> = [{ start: 0, end: masked.length }]
    const open: Array<number | null> = []
    for (let at = 0; at < masked.length; at += 1) {
      if (masked[at] === '(') open.push(/^\(\s*(?:SELECT|WITH|VALUES)\b/iu.test(masked.slice(at)) ? at : null)
      else if (masked[at] === ')') {
        const start = open.pop()
        if (start !== null && start !== undefined) ranges.push({ start, end: at + 1 })
      }
    }
    return ranges.map((range) => {
      // The text of this SELECT alone: every sub-select inside it is blanked out (length kept, so offsets and `?` counts hold).
      const own = ranges.reduce((text, other) => (other !== range && other.start >= range.start && other.end <= range.end
        ? text.slice(0, other.start) + ' '.repeat(other.end - other.start) + text.slice(other.end)
        : text), masked)
      const window = own.slice(range.start, range.end)
      const limit = /\bLIMIT\s+(\d+|\?)(?:\s*\+\s*(\d+))?/iu.exec(window)
      let resolved: { text: string; value: number | null } | null = null
      if (limit) {
        const tokenAt = range.start + limit.index + limit[0].search(/\d|\?/u)
        const raw = limit[1] === '?' ? params[(masked.slice(0, tokenAt).match(/\?/gu) ?? []).length] : Number(limit[1])
        resolved = { text: limit[0], value: typeof raw === 'number' && Number.isFinite(raw) ? raw + Number(limit[2] ?? 0) : null }
      } else if (/\bLIMIT\b/iu.test(window)) resolved = { text: 'LIMIT <expression>', value: null }
      return { ...range, aliases: aliasTables(window, tables), limit: resolved }
    })
  }

  /**
   * Problems of `sql`: a LIMIT (outermost or nested) that is not a bounded number (cap `cap`),
   * and plan steps that read a vault table whole — a SCAN, or a SEARCH constrained only by the
   * vault and two-valued columns — which only a LIMIT on the very SELECT that declares the table
   * bounds (a subquery's LIMIT never excuses another SELECT's scan).
   */
  function wholeTablePlanLines(conn: SqlConnection, sql: string, params: readonly SqlParam[], tables: ReadonlySet<string>, cap = limitCap) {
    const blocks = sqlBlocks(sql, params, tables)
    const limitProblems = blocks.flatMap((block) => (block.limit && (block.limit.value === null || block.limit.value > cap)
      ? [`${block.limit.text} is ${block.limit.value === null ? 'not a number or a bound parameter' : `above the cap ${cap}`} ← ${sql.slice(0, 140)}`]
      : []))
    if (singleRowAggregate(sql)) return limitProblems
    let plan: string[]
    try {
      plan = conn.all(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => String(row.detail))
    } catch {
      return limitProblems // a probe of a table this index does not have (the operation tolerates it)
    }
    const boundedBy = (alias: string) => {
      const declaring = blocks.filter((block) => block.aliases.has(alias))
      return declaring.length > 0 && declaring.every((block) => block.limit?.value != null) // an over-cap LIMIT is reported on its own, above
    }
    const scans = plan.filter((line) => {
      const step = /^(SCAN|SEARCH) (\w+)\b(.*)$/u.exec(line)
      if (!step || !blocks.some((block) => block.aliases.has(at(step, 2)))) return false
      if (/VIRTUAL TABLE INDEX \d+:\S/u.test(at(step, 3))) return false
      if (boundedBy(at(step, 2))) return false
      if (step[1] === 'SCAN') return true
      const constraints = /\(([^)]*)\)\s*$/u.exec(at(step, 3))?.[1] ?? ''
      return constraints.split(' AND ').map((term) => term.replace(/[<>=].*$/u, '').trim()).every((column) => unselectiveColumns.has(column))
    }).map((line) => `${line} ← ${sql.slice(0, 140)}`)
    return [...limitProblems, ...scans]
  }

  function vaultTables(conn: SqlConnection) {
    return new Set(conn.all("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").map((row) => String(row.name))
      .filter((name) => conn.all(`PRAGMA table_info("${name}")`).some((column) => column.name === 'vault_id')))
  }

  function seededIndex(conn: SqlConnection) {
    const index = nodeTestIndex({ conn, vaultId: 'vault_a' })
    const people = Array.from({ length: 8 }, (_, n) => personRecordFixture({ id: `person_${n}`, firstName: n < 2 ? 'Riley' : `Name${n}`, lastName: n === 0 ? 'Chen' : `Last${n}`, emails: [`p${n}@example.test`], mergedIds: [`person_old${n}`] }))
    const projects = Array.from({ length: 3 }, (_, n) => projectRecordFixture({ id: `project_${n}`, name: `Project ${n}`, ownerId: 'person_0', members: ['person_0', 'person_1'] }))
    const tasks = Array.from({ length: 8 }, (_, n) => taskRecordFixture({ id: `task_${n}`, name: `Task ${n}`, assignees: ['person_0'], projectId: 'project_0', ...(n > 0 ? { parentTaskId: 'task_0' } : {}) }))
    const notes = Array.from({ length: 4 }, (_, n) => noteRecordFixture({ id: `note_${n}`, body: `Note ${n} [t](poutine://object/task_0)`, people: ['person_0'] }))
    const teams = Array.from({ length: 2 }, (_, n) => createBlankObjectRecord('team', { id: `team_${n}`, name: `Team ${n}`, members: ['person_0'] } as Partial<TeamRecord>))
    index.indexWorkspace([], [], [...people, ...projects, ...tasks, ...notes, ...teams], '/vault')
    return index
  }

  // The seeded index is built once into a database file; each check runs on its own byte copy
  // of that file (the same rows, schema and statistics as a fresh seed, without re-seeding).
  let seedDir = ''
  let seededFile = ''
  let seededVaultId = ''
  let seededCopies = 0
  beforeAll(() => {
    seedDir = temp.make('poutine-bound-guard-')
    seededFile = join(seedDir, 'seeded.sqlite')
    const conn = openNodeSqliteConnection(seededFile)
    seededVaultId = seededIndex(conn).vaultId
    conn.close()
  })
  afterAll(() => {
    if (seedDir) rmSync(seedDir, { recursive: true, force: true })
  })

  function seededCopy() {
    const path = join(seedDir, `copy-${seededCopies += 1}.sqlite`)
    copyFileSync(seededFile, path)
    return openNodeSqliteConnection(path)
  }

  // A read-only check runs on the seeded file itself, opened read-only: no copy, no WAL files, no write.
  function seededReader() {
    return openNodeSqliteConnection(seededFile, { readOnly: true })
  }

  function boundViolations(run: (recorder: ReturnType<typeof recordingConnection>, db: ReadModelDb) => Array<{ op: string; statements: ReadonlyArray<{ sql: string; params: readonly SqlParam[] }> }>) {
    const recorder = recordingConnection(seededCopy())
    const conn = recorder.conn
    try {
      const tables = vaultTables(conn)
      return run(recorder, readModelDb(conn, seededVaultId)).flatMap(({ op, statements }) => statements
        .filter((statement) => /^\s*(SELECT|WITH)\b/iu.test(statement.sql))
        .flatMap((statement) => wholeTablePlanLines(conn, statement.sql, statement.params, tables, limitCapExceptions[op as ReadModelOpName]?.max ?? limitCap).map((line) => `READ-1 ${op}: ${line}`)))
    } finally {
      conn.close()
    }
  }

  function opViolations(ops: Partial<OpSamples>) {
    return boundViolations((recorder, db) => (Object.entries(ops) as Array<[ReadModelOpName, ReadonlyArray<never>]>).map(([op, argsList]) => ({
      op,
      statements: recorder.during(() => {
        for (const args of argsList) runReadModelOp(op, db, args)
      }),
    })))
  }

  /**
   * PF1/PF2: no read projects or sorts by a markdown body column (a note's `body`, a study's
   * `notebook`, a team's or report's body): list and search rows carry the stored `title` and
   * `excerpt`, and only the indexer and the object's file read touch the body. A SELECT list or
   * ORDER BY naming `<kind alias>."<body field>"` (or the bare column in an outer query) counts.
   */
  const markdownBodyColumns = readModelKindConfigs
    .map((config) => ({ alias: listSqlAlias(config.kind), column: readModelListBodyField(config.kind) }))
    .filter((entry): entry is { alias: string; column: string } => entry.column !== undefined)
  function bodyProjections(sql: string): string[] {
    const segments = [
      ...[...sql.matchAll(/\bSELECT\s+([\s\S]*?)\s+FROM\b/giu)].map((match) => at(match, 1)),
      ...[...sql.matchAll(/\bORDER BY\s+([\s\S]*?)(?=\s+LIMIT\b|$)/giu)].map((match) => at(match, 1)),
    ]
    return markdownBodyColumns.flatMap(({ alias, column }) => {
      const used = new RegExp(`(?:\\b${alias}\\.|[\\s(,]|^)"${column}"`, 'u')
      return segments.some((segment) => used.test(segment)) ? [`${alias}."${column}" in ${sql.slice(0, 160)}`] : []
    })
  }

  /** The reads that load whole texts by id: what they are for. */
  const bodyTextReads: Partial<Record<ReadModelOpName, string>> = {
    pendingEmbeddingTargets: 'reads the text of the batch it returns to be embedded, by rowid (at most the batch limit)',
  }

  it('projects and sorts by no markdown body column: rows carry the stored title and excerpt (PF1/PF2)', () => {
    const lists = markdownBodyColumns.length ? readModelKindConfigs.flatMap((config) => readModelListBodyField(config.kind)
      ? [config.kind, ...Object.values((objectListReadModelSortFields as Partial<Record<string, Record<string, string>>>)[config.kind] ?? {}).map((field) => `${config.kind}:${field}`)]
      : []) : []
    const recorder = recordingConnection(seededReader())
    try {
      const db = readModelDb(recorder.conn, seededVaultId)
      const statements = recorder.during(() => {
        for (const [op, argsList] of Object.entries(samples) as Array<[ReadModelOpName, ReadonlyArray<never>]>) {
          if (op in bodyTextReads) continue
          for (const args of argsList) runReadModelOp(op, db, args)
        }
        for (const entry of lists) {
          const [kind, field] = entry.split(':') as [ReadModelListKind, string | undefined]
          runReadModelOp('listRows', db, { input: { kind, page, filters: { archive: 'withArchived' }, ...(field ? { sort: [{ field, direction: 'asc' as const }] } : {}) } } as never)
        }
        runReadModelOp('globalSearchRows', db, { query: 'note' })
        runReadModelOp('globalSearchRows', db, { query: 'note', options: { sort: 'created', direction: 'asc' } })
      })
      expect(statements.filter((statement) => /^\s*(SELECT|WITH)\b/iu.test(statement.sql)).flatMap((statement) => bodyProjections(statement.sql))).toEqual([])
    } finally {
      recorder.conn.close()
    }
    expect(bodyProjections('SELECT n."id", n."body" FROM "note" n WHERE n."archived" = 0')).toHaveLength(1)
    expect(bodyProjections('SELECT n."id" FROM "note" n WHERE lower(n."body") LIKE ? ORDER BY n."body" ASC LIMIT ?')).toHaveLength(1)
    expect(bodyProjections('SELECT n."id" FROM "note" n WHERE lower(n."body") LIKE ? ORDER BY n."title" ASC LIMIT ?')).toEqual([])
  })

  it('names sample arguments for every registered operation', () => {
    expect(Object.keys(readModelOps).filter((op) => !(op in samples))).toEqual([])
  })

  it('runs no whole-table read outside the reviewed allowlist', () => {
    const checked = Object.fromEntries(Object.entries(samples).filter(([op]) => !(op in wholeTableReads))) as Partial<OpSamples>
    expect(opViolations(checked)).toEqual([])
  })

  it('keeps every allowlist entry needed and explained', () => {
    const needed = Object.keys(wholeTableReads).filter((op) => opViolations({ [op]: samples[op as ReadModelOpName] } as Partial<OpSamples>).length > 0)
    expect(Object.keys(wholeTableReads).filter((op) => !needed.includes(op) && op !== 'sqlConsole')).toEqual([])
    expect(Object.entries(wholeTableReads).filter(([, reason]) => (reason ?? '').length < 30).map(([op]) => op)).toEqual([])
  })

  it('reads the person roster only from its reviewed callers; the whole-table name candidates read is gone', () => {
    const rosterCallers = sourceFilesUnder('src').filter((file) => /['"]personRoster['"]/u.test(readFileSync(file, 'utf8'))).sort()
    // The static person pickers search the read model now (KIND-3: their picks are ids); the eval roster stays.
    // The eval prompts (while an eval panel is open) and each scheduled run's people context (read once per run, per vault).
    expect(rosterCallers).toEqual(['src/app/useAiTaskHelpers.ts'])
    expect(sourceFilesUnder('src').filter((file) => /\bpersonNameCandidates\b|\bqueryPersonNameCandidates\b/u.test(readFileSync(file, 'utf8')))).toEqual([])
  })

  it('flags the old whole-table person name candidates read (the check is live)', () => {
    // The shape name matching used to read: every person, no LIMIT (removed: personNameMatches).
    const oldPersonNameCandidates = (db: ReadModelDb) => {
      const vaults = vaultScopeSql(db.scope, 'p')
      return db.conn.all(`SELECT p."id", p."firstName", p."lastName", p."favorite", p."archived", p."createdAt", (SELECT GROUP_CONCAT(e."email", ' ') FROM "person_emails" e WHERE ${sameVaultSql('e', 'p')} AND e."personId" = p."id") AS "emails" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id"`, vaults.params)
    }
    const violations = boundViolations((recorder, db) => [{ op: 'personNameCandidates', statements: recorder.during(() => { oldPersonNameCandidates(db) }) }])
    expect(violations).toEqual([expect.stringMatching(/^READ-1 personNameCandidates: SEARCH p USING (COVERING )?INDEX \S+ \(vault_id=\?\)/u)])
    // A bounded read of the same table passes.
    expect(boundViolations((recorder, db) => [{ op: 'bounded', statements: recorder.during(() => { db.conn.all(`SELECT p."id" FROM "person" p WHERE ${vaultScopeSql(db.scope, 'p').sql} ORDER BY p."id" LIMIT 5`, vaultScopeSql(db.scope, 'p').params) }) }])).toEqual([])
  })

  it('judges each SELECT by its own LIMIT: a subquery LIMIT never excuses an outer scan, and a LIMIT above the cap fails (the check is live)', () => {
    const run = (sql: (scope: { sql: string }) => string, params: (scope: { params: SqlParam[] }) => SqlParam[] = (scope) => scope.params) => boundViolations((recorder, db) => {
      const vaults = vaultScopeSql(db.scope, 'p')
      return [{ op: 'planted', statements: recorder.during(() => { db.conn.all(sql(vaults), params(vaults as { params: SqlParam[] })) }) }]
    })
    // The outer walk of "person" has no LIMIT; the LIMIT 1 belongs to the email subquery.
    expect(run((vaults) => `SELECT p."id", (SELECT e."email" FROM "person_emails" e WHERE e."personId" = p."id" LIMIT 1) AS "email" FROM "person" p WHERE ${vaults.sql}`))
      .toEqual([expect.stringMatching(/^READ-1 planted: SEARCH p USING (COVERING )?INDEX \S+ \(vault_id=\?\)/u)])
    // A LIMIT on the SELECT that declares the table bounds it, with a literal or a bound parameter.
    expect(run((vaults) => `SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT 200`)).toEqual([])
    expect(run((vaults) => `SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT ?`, (vaults) => [...vaults.params, 50])).toEqual([])
    expect(run((vaults) => `SELECT m."id" FROM (SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT 5) m`)).toEqual([])
    // A huge LIMIT bounds nothing.
    expect(run((vaults) => `SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT 100000`))
      .toEqual([expect.stringMatching(/^READ-1 planted: LIMIT 100000 is above the cap 200/u)])
    expect(run((vaults) => `SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT ?`, (vaults) => [...vaults.params, 100000]))
      .toEqual([expect.stringMatching(/^READ-1 planted: LIMIT \? is above the cap 200/u)])
    // A nested LIMIT above the cap fails even under a small outer one.
    expect(run((vaults) => `SELECT m."id" FROM (SELECT p."id" FROM "person" p WHERE ${vaults.sql} ORDER BY p."id" LIMIT 5000) m LIMIT 5`))
      .toEqual([expect.stringMatching(/^READ-1 planted: LIMIT 5000 is above the cap 200/u)])
  })

  it('documents exactly the reviewed whole-table reads and LIMIT cap exceptions in docs/technical-guide.md (they cannot drift)', () => {
    const doc = readFileSync('docs/technical-guide.md', 'utf8')
    const paragraph = doc.split('\n').find((line) => line.startsWith('Bounded operations (READ-1)')) ?? ''
    const wholeTable = paragraph.slice(paragraph.indexOf('Whole-table reads allowed'), paragraph.indexOf('LIMIT cap exceptions'))
    const caps = paragraph.slice(paragraph.indexOf('LIMIT cap exceptions'), paragraph.indexOf('A single-row aggregate'))
    expect(wholeTable.length).toBeGreaterThan(100)
    expect(caps.length).toBeGreaterThan(50)
    const named = (text: string) => [...text.matchAll(/`(\w+)`/gu)].map((match) => at(match, 1)).filter((name) => name in readModelOps).sort()
    expect(named(wholeTable)).toEqual(Object.keys(wholeTableReads).sort())
    expect(named(caps)).toEqual(Object.keys(limitCapExceptions).sort())
  })

  it('caps the LIMIT of every operation, with a reasoned exception only where a bigger bound is the design', () => {
    expect(Object.entries(limitCapExceptions).filter(([, exception]) => (exception?.reason ?? '').length < 30).map(([op]) => op)).toEqual([])
    expect(Object.entries(limitCapExceptions).filter(([, exception]) => (exception?.max ?? 0) <= limitCap).map(([op]) => op)).toEqual([])
  })
})
