#!/usr/bin/env node
/**
 * SCAN-FIX-RR: moves declarations out of a component file into a sibling module so the file
 * satisfies react-refresh/only-export-components. Local declarations the moved code uses move
 * with it (shared ones are exported from the new module and imported back). Every importer of a
 * moved exported name is rewritten to the new module; nothing is re-exported from the old file.
 * Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/rr-move-exports.mjs <spec.json> [--write]
 * spec.json: [{ "file": "src/x/Old.tsx", "move": ["nameA"], "to": "src/x/newModule.ts" }]
 */
import fs from 'node:fs'
import path from 'node:path'
import { Project, SyntaxKind } from 'ts-morph'

const args = process.argv.slice(2)
const write = args.includes('--write')
const specs = JSON.parse(fs.readFileSync(args.find((arg) => !arg.startsWith('--')), 'utf8'))
const root = process.cwd()
const project = new Project({ tsConfigFilePath: path.join(root, 'tsconfig.app.json'), skipAddingFilesFromTsConfig: false })

function declaredNames(statement) {
  if (statement.isKind(SyntaxKind.VariableStatement)) return statement.getDeclarations().map((d) => d.getName())
  const name = statement.getName?.()
  return name ? [name] : []
}

function identifierNames(nodes) {
  const names = new Set()
  for (const node of nodes) {
    if (node.isKind(SyntaxKind.Identifier)) names.add(node.getText())
    for (const id of node.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const parent = id.getParent()
      if (parent && (parent.isKind(SyntaxKind.PropertyAccessExpression) || parent.isKind(SyntaxKind.PropertyAssignment) || parent.isKind(SyntaxKind.PropertySignature) || parent.isKind(SyntaxKind.JsxAttribute)) && parent.getNameNode?.() === id) continue
      names.add(id.getText())
    }
  }
  return names
}

function hasJsxNode(s) {
  return s.getDescendants().some((n) => n.isKind(SyntaxKind.JsxElement) || n.isKind(SyntaxKind.JsxSelfClosingElement) || n.isKind(SyntaxKind.JsxFragment))
}

function relModule(from, to) {
  let rel = path.relative(path.dirname(from), to).replace(/\.tsx?$/u, '')
  if (!rel.startsWith('.')) rel = `./${rel}`
  return rel
}

for (const spec of specs) {
  const file = project.getSourceFileOrThrow(path.join(root, spec.file))
  const toPath = path.join(root, spec.to)
  const topLevel = file.getStatements().filter((s) => declaredNames(s).length > 0)
  const byName = new Map()
  for (const s of topLevel) for (const n of declaredNames(s)) byName.set(n, s)
  const moved = new Set(spec.move.map((name) => {
    const s = byName.get(name)
    if (!s) throw new Error(`${spec.file}: no top-level ${name}`)
    return s
  }))
  const refs = new Map(topLevel.map((s) => [s, new Set([...identifierNames([s])].filter((id) => byName.has(id) && byName.get(id) !== s).map((id) => byName.get(id)))]))
  for (let changed = true; changed;) {
    changed = false
    for (const s of [...moved]) {
      for (const dep of refs.get(s) ?? []) {
        if (moved.has(dep)) continue
        if (!hasJsxNode(dep)) {
          moved.add(dep)
          changed = true
        }
      }
    }
  }
  const stayingDeps = new Set()
  for (const s of moved) for (const dep of refs.get(s) ?? []) if (!moved.has(dep)) stayingDeps.add(dep)
  const movedStatements = file.getStatements().filter((s) => moved.has(s))
  const remaining = file.getStatements().filter((s) => !moved.has(s) && !s.isKind(SyntaxKind.ImportDeclaration))
  const remainingIds = identifierNames(remaining)
  const movedIds = identifierNames(movedStatements)
  const movedNames = new Set(movedStatements.flatMap(declaredNames))
  const exportedBefore = new Set(movedStatements.filter((s) => s.isExported?.()).flatMap(declaredNames))
  const needBack = [...movedNames].filter((n) => remainingIds.has(n))
  const textOf = (s) => {
    const full = s.getFullText().replace(/^\n+/u, '')
    return full
  }
  const importLines = []
  for (const imp of file.getImportDeclarations()) {
    const clause = []
    const def = imp.getDefaultImport()
    const specifier = imp.getModuleSpecifierValue()
    const kept = imp.getNamedImports().filter((n) => movedIds.has(n.getAliasNode()?.getText() ?? n.getName()))
    const defUsed = def && movedIds.has(def.getText())
    const ns = imp.getNamespaceImport()
    const nsUsed = ns && movedIds.has(ns.getText())
    if (!kept.length && !defUsed && !nsUsed) continue
    const abs = specifier.startsWith('.') ? path.resolve(path.dirname(file.getFilePath()), specifier) : null
    const mod = abs ? relModule(toPath, abs) : specifier
    if (defUsed) clause.push(def.getText())
    if (nsUsed) clause.push(`* as ${ns.getText()}`)
    if (kept.length) clause.push(`{ ${kept.map((n) => n.getText()).join(', ')} }`)
    importLines.push(`import ${imp.isTypeOnly() ? 'type ' : ''}${clause.join(', ')} from '${mod}'`)
  }
  const stayingNames = [...stayingDeps].flatMap(declaredNames)
  if (stayingNames.length) importLines.push(`import { ${stayingNames.join(', ')} } from '${relModule(toPath, file.getFilePath())}'`)
  console.log(`  staying: ${stayingNames.join(",")}`)
  if (stayingNames.length && needBack.length) console.log(`  CYCLE: ${spec.file} <-> ${spec.to}`)
  const bodyParts = movedStatements.map((s) => {
    let text = textOf(s)
    const names = declaredNames(s)
    const needsExport = names.some((n) => needBack.includes(n) || exportedBefore.has(n))
    if (needsExport && !s.isExported?.()) text = text.replace(/^(\s*(?:\/\*\*[\s\S]*?\*\/\s*)?(?:\/\/[^\n]*\n\s*)*)/u, '$1export ')
    return text.trimEnd()
  })
  const hasJsx = movedStatements.some((s) => s.getDescendantsOfKind(SyntaxKind.JsxElement).length + s.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length + s.getDescendantsOfKind(SyntaxKind.JsxFragment).length > 0)
  if (hasJsx && toPath.endsWith('.ts')) throw new Error(`${spec.to} has JSX; name it .tsx`)
  const newText = `${importLines.join('\n')}\n\n${bodyParts.join('\n\n')}\n`
  console.log(`${spec.file}: move ${[...movedNames].join(', ')} -> ${spec.to}; back-imports ${needBack.join(', ') || '-'}`)
  const newFile = project.createSourceFile(toPath, newText, { overwrite: true })
  // importers
  const exported = [...movedNames].filter((n) => exportedBefore.has(n))
  const oldPath = file.getFilePath()
  for (const sf of project.getSourceFiles()) {
    if (sf === file || sf === newFile) continue
    for (const imp of sf.getImportDeclarations()) {
      if (!imp.getModuleSpecifierValue().startsWith('.')) continue
      const target = imp.getModuleSpecifierSourceFile()
      if (target !== file) continue
      const hit = imp.getNamedImports().filter((n) => exported.includes(n.getName()))
      if (!hit.length) continue
      const mod = relModule(sf.getFilePath(), toPath)
      const spec2 = hit.map((n) => n.getText())
      for (const n of hit) n.remove()
      const existing = sf.getImportDeclaration((d) => d.getModuleSpecifierSourceFile() === newFile)
      if (existing && existing.isTypeOnly() === imp.isTypeOnly()) existing.addNamedImports(spec2)
      else sf.insertImportDeclaration(imp.getChildIndex() + 1, { moduleSpecifier: mod, isTypeOnly: imp.isTypeOnly(), namedImports: spec2 })
      if (!imp.getNamedImports().length && !imp.getDefaultImport() && !imp.getNamespaceImport()) imp.remove()
    }
  }
  for (const dep of stayingDeps) if (dep.isKind(SyntaxKind.VariableStatement) || dep.setIsExported) dep.setIsExported(true)
  // old file: remove moved statements, add back-imports
  for (const s of movedStatements) s.remove()
  if (needBack.length) {
    file.addImportDeclaration({ moduleSpecifier: relModule(oldPath, toPath), namedImports: needBack })
  }
  // drop unused imports in old file
  const rest = identifierNames(file.getStatements().filter((s) => !s.isKind(SyntaxKind.ImportDeclaration)))
  for (const imp of file.getImportDeclarations()) {
    for (const n of imp.getNamedImports()) if (!rest.has(n.getAliasNode()?.getText() ?? n.getName())) n.remove()
    const d = imp.getDefaultImport()
    if (d && !rest.has(d.getText())) imp.removeDefaultImport()
    const ns = imp.getNamespaceImport()
    if (ns && !rest.has(ns.getText())) imp.removeNamespaceImport()
    const isEmpty = !imp.getNamedImports().length && !imp.getDefaultImport() && !imp.getNamespaceImport()
    if (isEmpty && imp.getImportClause()) imp.remove()
    else if (isEmpty && !imp.getImportClause()) continue
  }
}
if (write) await project.save()
else console.log('dry run (pass --write)')
