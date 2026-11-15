import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// READ-7 (docs/technical-guide.md#architecture-principles): windows read the index only
// through the read-model client (src/services/readModel/client/) and React only through the
// read-model hooks (src/app/readModel/). The index, its connection and its scoping helpers
// stay with the index owner and its lifecycle code; a failure names the rule it guards.

function sourceFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return sourceFilesUnder(path)
    if (!/\.(ts|tsx)$/u.test(path) || /\.(test|spec)\.(ts|tsx)$/u.test(path)) return []
    return [path]
  })
}

function testFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return testFilesUnder(path)
    return /\.(test|spec)\.(ts|tsx)$/u.test(path) ? [path] : []
  })
}

const readModelOwner = 'src/services/readModel/'
/** The device index owners' shared code (the desktop service's threads, the iOS owner's contexts, READ-6). */
const deviceIndexOwner = 'src/services/deviceIndex/'
const windowSources = [...sourceFilesUnder('src'), ...sourceFilesUnder('electron')].filter((path) => !path.startsWith('src/test/'))
const read = (path: string) => readFileSync(path, 'utf8')
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/[^\n]*/gu, '$1')

/**
 * The index itself: no window holds, builds or writes an index (READ-6); the device index
 * owners run this module (src/services/deviceIndex/). Nothing here may serve a feature read.
 */
const indexOwners: Record<string, string> = {
  'src/services/sqliteIndex.ts': 'the index itself (the owners\' writer runs it)',
}

const removedIndexReads = [
  'queryListRows', 'queryListFilterOptions', 'queryAggregateRollup', 'queryGlobalSearchRows', 'queryGlobalSearchRowsByIds',
  'queryObjectLinksTo', 'queryObjectLinksFrom', 'queryPersonIdsForEmail', 'queryPersonTrackerAccounts', 'queryPeopleWithEmails',
  'queryPersonRedirects', 'queryObjectReferrers', 'queryPersonNameCandidates',
  'queryObjectIdsWithTitle', 'queryObjectTitleCandidates', 'queryExistingObjectIds', 'queryObjectIdsWithColumnContaining',
  'queryObjectColumnValues', 'queryObjectIdsWithColumnValue', 'queryMaxColumnValue', 'queryObjectAncestorIds',
  'queryObjectDescendantIds', 'queryTeamMemberIds', 'queryTeamIdsForPerson', 'queryTeamSubteamEdges',
  'listPendingEmbeddingTargets', 'objectEmbeddingStats', 'semanticSearchRows', 'querySql',
]

describe('the index is read only through the read-model client (READ-7)', () => {
  it('calls no index read method outside the read-model owner (every read is a registered operation)', () => {
    const method = new RegExp(`\\.(${removedIndexReads.join('|')})\\??\\.?\\(`, 'u')
    const offenders = windowSources
      .filter((path) => !path.startsWith(readModelOwner))
      .filter((path) => method.test(withoutComments(read(path))))
    expect(offenders).toEqual([])
  })

  it('keeps PoutineIndex in the index owner, its lifecycle and write paths', () => {
    const offenders = windowSources
      .filter((path) => !path.startsWith(readModelOwner) && !path.startsWith(deviceIndexOwner) && !path.startsWith('electron/'))
      .filter((path) => !(path in indexOwners))
      .filter((path) => /\bPoutineIndex\b/u.test(withoutComments(read(path))))
    expect(offenders).toEqual([])
  })

  it('keeps connections, vault scoping and the in-window executor behind the owner and the client', () => {
    const ownerSide: Record<string, string> = {
      'src/services/sqliteIndex.ts': 'the index itself',
    }
    const lowLevel = /\b(SqlConnection|vaultScopeSql|sameVaultSql|readModelDb|ReadModelDb|runReadModelOp|runInWindowRequest|ownerIndexView|ownerIndexReader|indexReadModelDb)\b/u
    const offenders = windowSources
      .filter((path) => !path.startsWith(readModelOwner) && !path.startsWith(deviceIndexOwner))
      .filter((path) => !(path in ownerSide) && !(path in indexOwners))
      .filter((path) => lowLevel.test(withoutComments(read(path))))
    expect(offenders).toEqual([])
  })

  it('keeps the device index owners\' code out of window code (READ-6)', () => {
    const importsOwner = /from '[./]*(?:services\/)?deviceIndex\/(?!protocol')[^']*'/u
    const offenders = windowSources
      .filter((path) => path.startsWith('src/') && !path.startsWith(deviceIndexOwner))
      .filter((path) => importsOwner.test(read(path)))
    expect(offenders).toEqual([])
  })

  it('reads no index named workspaceIndex / listQueryIndex / primaryIndex in app, component, domain, learn or eval code', () => {
    const names = /\b(workspaceIndex|listQueryIndex|primaryIndex)\b/u
    const offenders = windowSources
      .filter((path) => /^src\/(app|components|domain|learn|eval)\//u.test(path))
      .filter((path) => names.test(withoutComments(read(path))))
    expect(offenders).toEqual([])
  })

  it('holds no index in a window: no live index handle, no index build (READ-6)', () => {
    const users = windowSources
      .filter((path) => path.startsWith('src/') && !path.startsWith(deviceIndexOwner) && !path.startsWith(readModelOwner))
      .filter((path) => /\b(useVaultIndexOwner|useVaultIndex|workspaceIndexRef|liveIndex|createWorkspaceIndex|createSqliteIndex|openPoutineIndex|startRebuild)\b/u.test(withoutComments(read(path))))
      .filter((path) => path !== 'src/services/sqliteIndex.ts')
      .sort()
    expect(users).toEqual([])
  })

  it('imports no read-model query function outside the owner (types are fine)', () => {
    const queryModules = ['queries', 'objectLookups', 'personIndex', 'objectRefs', 'objectLinks', 'objectHierarchy', 'teamIndex', 'semanticSearch', 'embeddings', 'indexMetadata', 'persistedObjectIds', 'indexState', 'sqlConsole', 'listSql', 'listSqlExtensions']
    const valueImport = new RegExp(`^import \\{(?![^}]*\\btype\\b[^,}]*\\})[^}]*\\} from '[./]*services/readModel/(${queryModules.join('|')})'`, 'mu')
    const lifecycle: Record<string, string> = {
      'src/services/sqliteIndex.ts': 'the index itself',
    }
    const offenders = windowSources
      .filter((path) => !path.startsWith(readModelOwner) && !(path in lifecycle))
      .filter((path) => read(path).split('\n').some((line) => valueImport.test(line) && !/^import type /u.test(line)))
    expect(offenders).toEqual([])
  })

  it('runs every registered operation through one registry (no second dispatch table)', () => {
    // The device index reader (both owners: the desktop's service, the iOS owner's JSContexts).
    const dispatchers = windowSources.filter((path) => !/\.test\.tsx?$/u.test(path) && /\brunReadModelOp\(/u.test(read(path)))
    expect(dispatchers.sort()).toEqual(['src/services/deviceIndex/indexReader.ts'])
  })

  it('keeps the name-matching file-link reads removed: the path index answers "who links this file" (PL-4, READ-3)', () => {
    // Built from parts so this file does not hold the names it forbids.
    const removed = [['objectIds', 'ByContainedTexts'], ['queryObjectIds', 'ByContainedTexts'], ['clipAsset', 'LinkColumns']].map((parts) => parts.join(''))
    const everySource = [...sourceFilesUnder('src'), ...sourceFilesUnder('electron')]
      .concat(['src', 'electron'].flatMap((dir) => testFilesUnder(dir)))
    const found = everySource.flatMap((path) => removed.filter((name) => read(path).includes(name)).map((name) => `${path}: ${name}`))
    expect(found).toEqual([])
  })
})
