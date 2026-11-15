// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { concernChecks, swallowedCatchSites } from '../../scripts/check-concern-owners.mjs'
import { useTempDirs } from '../test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const checks = concernChecks

function countFor(id: string, text: string): number {
  const check = checks.find((entry) => entry.id === id)
  if (!check) throw new Error(`no concern check ${id}`)
  return check.count(text, 'src/app/sample.ts')
}

/** Each case is a source text and the count the check reports for it. The counts pin what the
 *  checker's regexes matched before they were rewritten as linear scans. */
const countCases: Array<[string, string, string, number]> = [
  ['object-picker-owner', 'role listbox', '<div role="listbox" /> <b role=\'{listbox}\'>', 2],
  ['object-picker-owner', 'role not listbox', '<div role="option" /> role=listbox', 0],
  ['object-picker-owner', 'debounced search hook', 'useDebouncedObjectSearch(q); useDebouncedSearch (q); useDebouncedFoo(q)', 2],
  ['object-picker-owner', 'limit constant', 'const aPickerLimit = 5; const myResultsLimit=\n 12; const nopickerLimit = x; const PickerLimit = 3', 2],
  ['object-picker-owner', 'limit keyword inside a name', 'aPickerbLimit = 1; xResultOptionLookupLimit  =  22; PickerLimit = 1; aPicker = 1', 2],
  ['object-picker-owner', 'search call with a limit', 'search(q, 5); searchObjectReferences ?.(q, 7); forKind(a)(q, 3); search(q, n); search(a(b), 2)', 2],
  ['serial-queue-owner', 'async chain step', 'x = (async () => {\n try {\n await run()\n } catch {\n }\n return next()\n})', 1],
  ['serial-queue-owner', 'void chain step is allowed', 'void (async () => { try { await run() } catch { } return next() })', 0],
  ['serial-queue-owner', 'then with the same handler', 'p.then(f, f); p.then(f, g); q.then(h, h)', 2],
  ['component-pane-owner', 'plain and optional calls', 'componentsInstall(a); componentsRemove ?. (a); componentsVerify?.(a); componentsCancelAll\n(a); componentsCancel (a)', 5],
  ['component-pane-owner', 'not a call', 'componentsInstall; componentsInstallX(a); mycomponentsInstall(a); componentSourceSave ? (a)', 0],
  ['component-pane-owner', 'source save and test', 'componentSourceSave(a); componentSourceTest  ?.  (a)', 2],
  ['diagnostics-export-owner', 'name holds both words', 'writeFileSync(diagnosticReportExport, x); writeFile( exportThenDiagnostic, x)', 2],
  ['diagnostics-export-owner', 'join into the diagnostics folder', "writeFileSync(join(root, 'diagnostics', 'my-export.json'), x); writeFile(join(root, \"diagnostics\" , 'a'))", 1],
  ['diagnostics-export-owner', 'other writes', 'writeFileSync(other, x); readFile(diagnosticExport)', 0],
  ['eval-view-set', 'the four tabs in order', "const tabs = ['test-gen', 'pairs', 'eval', 'model-comparison']", 1],
  ['eval-view-set', 'a different order', "const tabs = ['pairs', 'test-gen', 'eval', 'model-comparison']", 0],
  ['restore-moves-leftovers', 'checkout without a leftover move', 'function a() {\n  finishRestoreCheckout(x)\n}', 1],
  ['restore-moves-leftovers', 'checkout after a move', 'function a() {\n  moveRestoreLeftovers (x)\n  finishRestoreCheckout (x)\n}', 0],
  ['restore-moves-leftovers', 'the definition is not a call', 'function finishRestoreCheckout (x) {\n}\nfunction b() {\n  finishRestoreCheckout(x)\n}', 1],
  ['project-parent-write', 'coordinator without the ancestry check', 'x = createObjectMutationCoordinator({\n  a,\n})\n', 1],
  ['project-parent-write', 'coordinator with the check', 'x = createObjectMutationCoordinator({\n  ancestorIdsOf: f,\n  })\n', 0],
  ['project-parent-write', 'check only after the close', 'createObjectMutationCoordinator({ a })\n\n\n  })\nancestorIdsOf: f', 1],
  ['rollback-conditional-write', 'indented export async function body', 'export async function restoreNote() {\n  queueVaultTextWrite(a)\n  queueVaultTextWrite (b)\n}\nfunction other() {\n  queueVaultTextWrite(c)\n}', 2],
  ['rollback-conditional-write', 'one-line function and generator', 'function* rollbackA() { queueVaultTextWrite(a) }\n  function restoreB() {\n    queueVaultTextWrite(a)\n  }\nfunction restoreC(){\n}', 2],
]

describe('check-concern-owners regex sites', () => {
  it.each(countCases)('%s: %s', (id, _name, text, expected) => {
    expect(countFor(id, text)).toBe(expected)
  })

  it('reads registerPlugin names in order and skips comments and member calls', () => {
    const check = checks.find((entry) => entry.id === 'register-plugin-once')
    const text = [
      "registerPlugin('Alpha')",
      "registerPlugin<Foo.Bar, Baz>( 'Beta')",
      "// registerPlugin('Gamma')",
      "x.registerPlugin('Delta')",
      "registerPlugin ('Eps1' , 1)",
      "registerPlugin<Foo>\n('Zeta')",
      "registerPlugin(1)",
    ].join('\n')
    expect(check?.occurrences?.(text)).toEqual(['Alpha', 'Beta', 'Eps1', 'Zeta'])
  })

  it('finds a swallowed catch on a write path', () => {
    const root = temp.make()
    const files: Record<string, string> = {
      'src/app/a.ts': 'save().catch(() => undefined)\nwriteVaultFile(a).catch((_e) => null)\nwriteVaultFile(a).catch(() => [ ])\nunlink ?. (p).catch( ( ) => {})\n',
      'src/app/b.ts': 'writeVaultFile(a).catch(() => 7)\nwriteVaultFile(a).catch((e) => false)\nwriteVaultFile(a).catch(() => void 0)\nrm(p).catch(() => "")\nrm(p).catch(() => \'\')\nremoveTreeSync(p).catch(() => undefined)\nremovePathSync(p).catch(() => null)\n',
      'src/app/c.ts': 'async function f() {\n  try {\n    await chmod(p, 1)\n  } catch {\n  }\n}\n',
    }
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true })
      writeFileSync(join(root, rel), text)
    }
    const sites = swallowedCatchSites(root).map((site) => `${site.rel}:${site.line}`)
    expect(sites).toEqual(['src/app/a.ts:2', 'src/app/a.ts:3', 'src/app/a.ts:4', 'src/app/b.ts:3', 'src/app/b.ts:4', 'src/app/b.ts:5', 'src/app/b.ts:6', 'src/app/b.ts:7', 'src/app/c.ts:2'])
  })
})
