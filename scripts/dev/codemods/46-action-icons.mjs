#!/usr/bin/env node
/**
 * Item 46 (R7b E5): one Edit, one Share and one Refresh icon.
 *
 * Every direct lucide-react import of an edit, share or refresh glyph outside the owner
 * (src/components/phoneActionBarModel.tsx) becomes the owner's EditActionIcon,
 * ShareActionIcon or RefreshActionIcon: the lucide specifier is dropped, each identifier
 * bound to it is renamed, and the owner import is added (or extended). RotateCcw is
 * restore, not refresh, and SquarePen is compose (new note), not edit: both stay.
 *
 * Dry run by default (prints each rewrite); pass --write to apply.
 *
 *   node scripts/dev/codemods/46-action-icons.mjs
 *   node scripts/dev/codemods/46-action-icons.mjs --write
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Node, Project, SyntaxKind } from 'ts-morph'
import { actionIconOwnerFile, actionIconOwnerNames } from '../../../eslint-rules/actionIcons.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const owner = path.join(repoRoot, actionIconOwnerFile)

function isBindingUse(identifier) {
  const parent = identifier.getParent()
  if (Node.isImportSpecifier(parent)) return false
  if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === identifier) return false
  if ((Node.isPropertyAssignment(parent) || Node.isPropertySignature(parent) || Node.isJsxAttribute(parent)) && parent.getNameNode() === identifier) return false
  return true
}

function main() {
  const project = new Project({ skipAddingFilesFromTsConfig: true })
  project.addSourceFilesAtPaths([path.join(repoRoot, 'src/**/*.{ts,tsx}'), path.join(repoRoot, 'electron/**/*.{ts,tsx}')])
  let changed = 0
  for (const file of project.getSourceFiles()) {
    if (file.getFilePath() === owner) continue
    const renames = new Map()
    for (const decl of file.getImportDeclarations()) {
      if (decl.getModuleSpecifierValue() !== 'lucide-react') continue
      for (const spec of decl.getNamedImports()) {
        const target = actionIconOwnerNames[spec.getName()]
        if (!target) continue
        renames.set((spec.getAliasNode() ?? spec.getNameNode()).getText(), target)
        spec.remove()
      }
      if (decl.getNamedImports().length === 0 && !decl.getDefaultImport() && !decl.getNamespaceImport()) decl.remove()
    }
    if (renames.size === 0) continue
    for (const identifier of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const target = renames.get(identifier.getText())
      if (target && isBindingUse(identifier)) identifier.replaceWithText(target)
    }
    let relative = path.relative(path.dirname(file.getFilePath()), owner).replace(/\.tsx$/u, '')
    if (!relative.startsWith('.')) relative = `./${relative}`
    const names = [...new Set(renames.values())].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
    const existing = file.getImportDeclaration((decl) => decl.getModuleSpecifierValue() === relative && !decl.isTypeOnly())
    if (existing) {
      const have = new Set(existing.getNamedImports().map((spec) => spec.getName()))
      existing.addNamedImports(names.filter((name) => !have.has(name)))
    } else {
      const lucide = file.getImportDeclaration((decl) => decl.getModuleSpecifierValue() === 'lucide-react')
      const index = lucide ? lucide.getChildIndex() + 1 : file.getImportDeclarations().at(-1).getChildIndex() + 1
      file.insertStatements(index, `import { ${names.join(', ')} } from '${relative}'`)
    }
    changed += 1
    console.log(`${path.relative(repoRoot, file.getFilePath())}: ${[...renames].map(([from, to]) => `${from} -> ${to}`).join(', ')}`)
  }
  if (write) project.saveSync()
  console.log(`${changed} files ${write ? 'rewritten' : 'would change (dry run; pass --write)'}`)
}

if (import.meta.main) main()
