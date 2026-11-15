// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// A dep array names one kind's entry (`byId.task`), never a whole per-kind map: wiring.md section 3.
const MAPS = new Set(['byId', 'records', 'rows', 'editorStates'])
// The owners that build a map and hand it on whole.
const PRODUCERS = new Set(['src/app/contexts/VaultRecordsContext.tsx', 'src/app/contexts/VaultDraftsContext.tsx', 'src/app/useDerivedFilteredLists.ts'])
// Identifiers named like a map that are not a per-kind map, file to name to reason. A test fails when an entry matches no dep.
const EXCEPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'src/components/DeleteBlockedDialog.tsx': { rows: 'a local list of dialog rows' },
  'src/components/TrackerMirrorPeopleMapping.tsx': { rows: 'a local list of mapping table rows' },
  'src/components/useListWindow.ts': { rows: 'the count of unmeasured rows in a list window (`unmeasured.rows`)' },
  'src/learn/components/ConceptView.tsx': { byId: 'one learn pack\'s concepts by concept id, not a per-kind map' },
}
const HOOKS = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect'])

export function bareMapDeps(source: string, fileName = 'a.tsx'): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const hits: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && HOOKS.has(node.expression.text)) {
      const deps = node.arguments[1]
      if (deps && ts.isArrayLiteralExpression(deps)) {
        for (const dep of deps.elements) {
          const name = ts.isIdentifier(dep) ? dep.text : ts.isPropertyAccessExpression(dep) ? dep.name.text : ''
          if (MAPS.has(name)) hits.push(dep.getText(file))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return hits
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [full] : []
  })
}

describe('per-kind maps in dep arrays', () => {
  it('finds a bare map and allows an entry', () => {
    expect(bareMapDeps('useMemo(() => 1, [byId])')).toEqual(['byId'])
    expect(bareMapDeps('useEffect(() => {}, [ctx.records])')).toEqual(['ctx.records'])
    expect(bareMapDeps('useMemo(() => 1, [byId.task, other])')).toEqual([])
  })

  it('no dep array outside a producer names a whole map', () => {
    const hits = sourceFiles('src').filter((file) => !PRODUCERS.has(file.replaceAll('\\', '/')))
      .flatMap((file) => bareMapDeps(readFileSync(file, 'utf8'), file)
        .filter((dep) => !Object.hasOwn(EXCEPTIONS[file.replaceAll('\\', '/')] ?? {}, dep.split('.').at(-1) ?? ''))
        .map((dep) => `${file}: ${dep}`))
    expect(hits).toEqual([])
  })

  it('every exception matches a real dep', () => {
    const stale = Object.entries(EXCEPTIONS).flatMap(([file, names]) => Object.keys(names)
      .filter((name) => !bareMapDeps(readFileSync(file, 'utf8'), file).some((dep) => dep.split('.').at(-1) === name))
      .map((name) => `${file}: ${name}`))
    expect(stale).toEqual([])
  })
})

// Plan 59 (E12): a direct runKindSave call outside the default save and the orchestrators is an untracked save.
describe('runKindSave callers', () => {
  const allowed = (file: string) => file.startsWith('src/app/orchestrators/') || file === 'src/app/kindHooks/kindDefaults.ts' || file.endsWith('.test.ts') || file.endsWith('.test.tsx') || file.startsWith('src/test/')
  it('only kindDefaults and the orchestrators call runKindSave', () => {
    const callers = sourceFiles('src').map((file) => file.replaceAll('\\', '/')).filter((file) => !allowed(file) && /\brunKindSave\(/.test(readFileSync(file, 'utf8')))
    expect(callers).toEqual([])
  })
})
