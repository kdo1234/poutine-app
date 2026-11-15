// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { recordRatchet } from '../test/ratchetRecord'
import { idPrefixKindTableSites, kindBranchCountsByFile, kindListingSites, objectKindNames, scanKindBranches, scanRepoIdPrefixKindTables, scanRepoKindBranches, scanRepoKindListingSites } from './kindBranchScan'

// KIND-2 (docs/technical-guide.md#architecture-principles): code must not branch on a
// specific object kind. A per-kind branch is a kind- or type-valued expression compared
// with an object-kind literal, a `case` on one, an object literal with two or more
// object-kind keys, or an array of two or more object-kind literals (kindBranchScan.ts).
// Not scanned: tests, generated files, and the modules a descriptor declares under
// `[code] modules`. Values that are not object kinds are not counted (the type checker:
// a job type or a clip mode; or a `@notObjectKind <reason>` JSDoc tag on the type or constant).

const branchFailure = 'derive it from the descriptor or declare a kind-owned module under [code]'

describe('KIND-2 per-kind branch guard (docs/technical-guide.md#architecture-principles)', () => {
  const kinds = objectKindNames()

  it('detects every branch shape the definition names', () => {
    const planted = [
      "if (kind === 'task') label = record.name",
      "switch (panel.type) { case 'note': break }",
      "const labels = { task: 'Task', note: 'Note' }",
      "const kinds = ['task', 'note']",
      "if (status === 'done') ok()",
    ].join('\n')
    expect(scanKindBranches('src/planted.ts', planted, kinds).map((hit) => [hit.line, hit.shape])).toEqual([
      [1, 'compare'], [2, 'case'], [3, 'keyed'], [3, 'keyed'], [4, 'list'],
    ])
  })

  it('with the type checker, does not count values that are not object kinds', () => {
    const planted = [
      "type JobType = 'routine' | 'import' | 'pairs'",
      'declare const job: { type: JobType }',
      "if (job.type === 'routine') {}",
      "/** @notObjectKind a tracker's assignee type */",
      "type Assignee = { kind: 'person' } | { kind: 'team' }",
      'declare const assignee: Assignee',
      "if (assignee.kind === 'person') {}",
      "/** @notObjectKind slash verbs */",
      "const verbs = new Set(['task', 'note', 'search'])",
      "type Panel = { type: 'list' | 'settings' | " + [...kinds].map((kind) => `'${kind}'`).join(' | ') + ' }',
      'declare const panel: Panel',
      "if (panel.type === 'person') {} else if (panel.type === 'project') {}",
    ].join('\n')
    expect(scanPlantedWithChecker(planted).map((hit) => [hit.line, hit.text])).toEqual([[12, "panel.type === 'person'"], [12, "panel.type === 'project'"]])
  })

  it('finds no per-kind branch in src/', () => {
    const hits = scanRepoKindBranches()
    expect(hits.map((hit) => `${hit.file}:${hit.line} ${hit.text} — ${branchFailure}`)).toEqual([])
    expect([...kindBranchCountsByFile(hits)]).toEqual([])
    expect(recordRatchet('KIND-2', 'kind-branches', hits.length)).toBeNull()
  })

  it('no script edits a marked block', () => {
    const editors = ['applyKindOpsToText', 'renderMarkedUnit']
    const scripts = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? scripts(join(dir, entry.name)) : /\.mjs$/u.test(entry.name) ? [join(dir, entry.name)] : []))
    const offenders = scripts('scripts').filter((file) => editors.some((name) => readFileSync(join(process.cwd(), file), 'utf8').includes(name)))
    expect(offenders).toEqual([])
  })

  it('detects a hand-written id-prefix → kind table in each of its shapes, and not a single-kind id check', () => {
    const planted = [
      "function kindOf(id: string) {",
      "  if (id.startsWith('task_')) return 'task'",
      "  if (id.startsWith('note_')) return 'note'",
      "  return null",
      "}",
      "const viaTernary = (id: string) => id.startsWith('card_') ? 'card' : id.startsWith('team_') ? 'team' : null",
      "const byPrefix = { routine_: 'routine', report_: 'report' }",
      "const pairs = [['study_', 'study'], ['learnday_', 'learnday']]",
      "const isTask = (id: string) => id.startsWith('task_')",
      "function merge(id: string) { if (id.startsWith('paper_')) visit(id); if (id.startsWith('note_')) visit(id) }",
    ].join('\n')
    expect(idPrefixKindTableSites('src/planted.ts', planted, kinds).map((site) => [site.line, site.kinds])).toEqual([
      [1, ['note', 'task']], [6, ['card', 'team']], [7, ['report', 'routine']], [8, ['learnday', 'study']],
    ])
  })

  it('maps an id to its kind only through the kind config (objectKindForId), never a hand-written prefix table', () => {
    expect(scanRepoIdPrefixKindTables().map((site) => `${site.file}:${site.line} maps ${site.kinds.join(', ')} id prefixes by hand; use objectKindForId (src/domain/objectKindConfig.ts).`)).toEqual([])
  })

  it('KIND-1: a planted list of eight kinds is found, and src/ has none', () => {
    const eight = [...kinds].slice(0, 8)
    expect(kindListingSites('src/planted.ts', `const all = [${eight.map((kind) => `'${kind}'`).join(', ')}]`, kinds)).toHaveLength(1)
    expect(scanRepoKindListingSites().map((site) => `${site.file}:${site.line} lists ${site.kinds} kinds — ${branchFailure}`)).toEqual([])
  })
})

/** Scans one in-memory file with a type checker (a one-file program). */
function scanPlantedWithChecker(text: string) {
  const fileName = '/planted/planted.ts'
  const host = ts.createCompilerHost({ noEmit: true, strict: true })
  const original = host.getSourceFile.bind(host)
  host.getSourceFile = (name, version) => (name === fileName ? ts.createSourceFile(name, text, version, true) : original(name, version))
  const fileExists = host.fileExists.bind(host)
  host.fileExists = (name) => name === fileName || fileExists(name)
  const program = ts.createProgram([fileName], { noEmit: true, strict: true, noLib: true }, host)
  return scanKindBranches('src/planted.ts', text, objectKindNames(), { checker: program.getTypeChecker(), source: program.getSourceFile(fileName) })
}
