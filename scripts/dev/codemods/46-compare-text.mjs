#!/usr/bin/env node
/**
 * Item 46 (L10N-12, D6): retire every `.localeCompare(` in app code.
 *
 * A call that orders text a person reads (names, titles, labels, terms) becomes
 * `compareText(a, b)` from src/domain/appLocale.ts (app-locale collation, numeric,
 * base sensitivity). Every other call orders machine text (ids, ISO timestamps, date
 * keys, paths, map keys, hashes) and becomes `compareCodePoints(a, b)` from
 * src/domain/compareCodePoints.ts, the vault/storage order (PF15). The display sites
 * are listed below by file and receiver text; anything not listed is machine order.
 * A machine-order call that passes locale options is refused (the list must decide it).
 *
 * Dry run by default (prints each rewrite); pass --write to apply.
 *
 *   node scripts/dev/codemods/46-compare-text.mjs
 *   node scripts/dev/codemods/46-compare-text.mjs --write
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node, Project, SyntaxKind } from 'ts-morph'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')

/** file -> receiver texts whose localeCompare orders displayed text. */
const displaySites = {
  'src/app/trackerMirrorMappingModel.ts': ['a'],
  'src/app/useMountedVaultsController.ts': ['left.name'],
  'src/components/SchemaPanel.tsx': ['a'],
  'src/components/VaultSwitcher.tsx': ['vaultRecordDisplayName(left.vault)'],
  'src/domain/calendarModel.ts': ['a.title'],
  'src/domain/listCounts.ts': ['left.singular', 'left.text'],
  'src/domain/references.ts': ['a'],
  'src/domain/taskListView.ts': ['projectLabel(left)'],
  'src/eval/taskEvalHelpers.tsx': ['left[0]'],
  'src/eval/taskEvalPrompts.ts': ['left.firstName'],
  'src/learn/domain/glossary.ts': ['a.term'],
  'src/services/aiProviders.ts': ['left.name'],
  'src/services/trackerMirror/gitlabConnector.ts': ['a.name'],
  'src/services/vaultFileBrowser.ts': ['left.name'],
}

const owners = {
  compareText: path.join(repoRoot, 'src/domain/appLocale.ts'),
  compareCodePoints: path.join(repoRoot, 'src/domain/compareCodePoints.ts'),
}

const project = new Project({ tsConfigFilePath: path.join(repoRoot, 'tsconfig.app.json'), skipAddingFilesFromTsConfig: true })
project.addSourceFilesAtPaths([
  path.join(repoRoot, 'src/**/*.{ts,tsx}'),
  `!${path.join(repoRoot, 'src/**/*.test.{ts,tsx}')}`,
])

function unwrap(node) {
  return Node.isParenthesizedExpression(node) ? node.getExpression() : node
}

function ensureImport(sourceFile, name) {
  const owner = owners[name]
  if (sourceFile.getFilePath() === owner) return
  const existing = sourceFile.getImportDeclarations().find((decl) => decl.getModuleSpecifierSourceFile()?.getFilePath() === owner && !decl.isTypeOnly())
  if (existing) {
    if (!existing.getNamedImports().some((spec) => spec.getName() === name)) existing.addNamedImport(name)
    return
  }
  let specifier = path.relative(path.dirname(sourceFile.getFilePath()), owner).replace(/\.ts$/u, '')
  if (!specifier.startsWith('.')) specifier = `./${specifier}`
  // A module node runs directly (build scripts) spells relative imports with `.ts`; keep its style.
  if (sourceFile.getImportDeclarations().some((decl) => /^\.{1,2}\/.*\.ts$/u.test(decl.getModuleSpecifierValue()))) specifier += '.ts'
  // Repo style: single quotes, no semicolon (addImportDeclaration would print `"…";`).
  const imports = sourceFile.getImportDeclarations()
  const index = imports.length ? imports.at(-1).getChildIndex() + 1 : 0
  sourceFile.insertStatements(index, `import { ${name} } from '${specifier}'${imports.length ? '' : '\n'}`)
}

let total = 0
const counts = { compareText: 0, compareCodePoints: 0 }
for (const sourceFile of project.getSourceFiles()) {
  const rel = path.relative(repoRoot, sourceFile.getFilePath())
  const display = displaySites[rel] ?? []
  const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const callee = call.getExpression()
    return Node.isPropertyAccessExpression(callee) && callee.getName() === 'localeCompare'
  })
  if (calls.length === 0) continue
  const used = new Set()
  // Innermost-last order keeps outer node positions valid while inner calls are replaced first.
  for (const call of calls.reverse()) {
    const receiver = unwrap(call.getExpression().getExpression()).getText()
    const [first, ...rest] = call.getArguments()
    const name = display.includes(receiver) ? 'compareText' : 'compareCodePoints'
    if (name === 'compareCodePoints' && rest.length > 0) throw new Error(`${rel}:${call.getStartLineNumber()} passes locale options; list it as display or machine order by hand`)
    const replacement = `${name}(${receiver}, ${unwrap(first).getText()})`
    console.log(`${rel}:${call.getStartLineNumber()}  ${call.getText()}  ->  ${replacement}`)
    if (write) call.replaceWithText(replacement)
    used.add(name)
    counts[name] += 1
    total += 1
  }
  if (write) {
    for (const name of used) ensureImport(sourceFile, name)
    sourceFile.saveSync()
  }
}
console.log(`${total} calls: ${counts.compareText} compareText, ${counts.compareCodePoints} compareCodePoints${write ? ' (written)' : ' (dry run)'}`)
