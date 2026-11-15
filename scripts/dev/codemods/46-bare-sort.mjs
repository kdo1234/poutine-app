#!/usr/bin/env node
/**
 * Item 46 (L10N-12, D6): retire every bare `.sort()` in app code (src/ and electron/).
 *
 * A bare sort orders by UTF-16 unit, neither the display collation nor the vault's code-point
 * order. Every call found sorts machine text (ids, keys, paths, timestamps, origins, table names)
 * and becomes `.sort(compareCodePoints)` from src/domain/compareCodePoints.ts, the vault/storage
 * order (PF15). Display lists are sorted by label with `sortByText` (src/domain/appLocale.ts) at the
 * place that knows the label, so none is rewritten here. `URLSearchParams.sort()` is not an array
 * sort and is left alone. Tests and test helpers keep their sorts (they never order displayed text).
 *
 * Dry run by default (prints each rewrite); pass --write to apply.
 *
 *   node scripts/dev/codemods/46-bare-sort.mjs
 *   node scripts/dev/codemods/46-bare-sort.mjs --write
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node, Project, SyntaxKind } from 'ts-morph'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const owner = path.join(repoRoot, 'src/domain/compareCodePoints.ts')

const project = new Project({ tsConfigFilePath: path.join(repoRoot, 'tsconfig.app.json'), skipAddingFilesFromTsConfig: true })
project.addSourceFilesAtPaths([
  path.join(repoRoot, 'src/**/*.{ts,tsx}'),
  path.join(repoRoot, 'electron/**/*.ts'),
  `!${path.join(repoRoot, '**/*.test.{ts,tsx}')}`,
  `!${path.join(repoRoot, '**/*.generated.*')}`,
  `!${path.join(repoRoot, 'src/test/**')}`,
  `!${path.join(repoRoot, 'src/tests/**')}`,
  `!${path.join(repoRoot, 'electron/testFixtures/**')}`,
])

function ensureImport(sourceFile) {
  if (sourceFile.getFilePath() === owner) return
  const existing = sourceFile.getImportDeclarations().find((decl) => decl.getModuleSpecifierSourceFile()?.getFilePath() === owner && !decl.isTypeOnly())
  if (existing) {
    if (!existing.getNamedImports().some((spec) => spec.getName() === 'compareCodePoints')) existing.addNamedImport('compareCodePoints')
    return
  }
  let specifier = path.relative(path.dirname(sourceFile.getFilePath()), owner).replace(/\.ts$/u, '')
  if (!specifier.startsWith('.')) specifier = `./${specifier}`
  if (sourceFile.getImportDeclarations().some((decl) => /^\.{1,2}\/.*\.ts$/u.test(decl.getModuleSpecifierValue()))) specifier += '.ts'
  const imports = sourceFile.getImportDeclarations()
  const index = imports.length ? imports.at(-1).getChildIndex() + 1 : 0
  sourceFile.insertStatements(index, `import { compareCodePoints } from '${specifier}'${imports.length ? '' : '\n'}`)
}

let total = 0
for (const sourceFile of project.getSourceFiles()) {
  const rel = path.relative(repoRoot, sourceFile.getFilePath())
  const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const callee = call.getExpression()
    return Node.isPropertyAccessExpression(callee) && callee.getName() === 'sort' && call.getArguments().length === 0
      && !/searchParams$/u.test(callee.getExpression().getText())
  })
  if (calls.length === 0) continue
  for (const call of calls.reverse()) {
    console.log(`${rel}:${call.getStartLineNumber()}`)
    if (write) call.addArgument('compareCodePoints')
    total += 1
  }
  if (write) {
    ensureImport(sourceFile)
    sourceFile.saveSync()
  }
}
console.log(`${total} calls -> .sort(compareCodePoints)${write ? ' (written)' : ' (dry run)'}`)
