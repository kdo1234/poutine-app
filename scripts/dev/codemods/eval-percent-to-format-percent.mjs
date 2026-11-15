#!/usr/bin/env node
/**
 * DUP-AUDIT-2: formatEvalPercent(x) becomes formatPercent(x, 1, 'scaled') (src/domain/appLocale.ts),
 * the same output for every caller. Rewrites each call and fixes the imports.
 * Dry run by default; pass --write to apply.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Project, SyntaxKind } from 'ts-morph'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const project = new Project({ tsConfigFilePath: path.join(repoRoot, 'tsconfig.app.json'), skipAddingFilesFromTsConfig: true })
const files = ['src/components/ModelInfoPanel.tsx', 'src/eval/taskEvalHelpers.tsx', 'src/eval/useTaskEval.tsx']

for (const rel of files) {
  const sf = project.addSourceFileAtPath(path.join(repoRoot, rel))
  const calls = sf.getDescendantsOfKind(SyntaxKind.CallExpression).filter((c) => c.getExpression().getText() === 'formatEvalPercent')
  // innermost first so nested calls stay valid
  for (const call of calls.reverse()) {
    const args = call.getArguments().map((a) => a.getText())
    if (args.length !== 1) throw new Error(`${rel}: unexpected arity`)
    call.replaceWithText(`formatPercent(${args[0]}, 1, 'scaled')`)
  }
  for (const imp of sf.getImportDeclarations()) {
    for (const named of imp.getNamedImports()) {
      if (named.getName() === 'formatEvalPercent') named.remove()
    }
  }
  const locale = sf.getImportDeclarations().find((d) => /\/domain\/appLocale$/.test(d.getModuleSpecifierValue()))
  if (locale) locale.addNamedImport('formatPercent')
  else sf.addImportDeclaration({ moduleSpecifier: path.relative(path.dirname(sf.getFilePath()), path.join(repoRoot, 'src/domain/appLocale')).replace(/^(?!\.)/, './'), namedImports: ['formatPercent'] })
  console.log(`${rel}: ${calls.length} calls`)
  if (write) sf.saveSync()
}
