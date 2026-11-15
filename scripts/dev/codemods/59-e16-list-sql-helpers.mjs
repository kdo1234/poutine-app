#!/usr/bin/env node
/**
 * E16 step 1: listSqlExtensions.ts keeps only the kind entries and chat; its four types move to
 * listSqlExtensionTypes.ts and every other top-level declaration to listSqlHelpers.ts (exported).
 * No SQL byte changes. Dry run by default; pass --write to apply.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'services', 'readModel')
const write = process.argv.includes('--write')
const srcPath = path.join(dir, 'listSqlExtensions.ts')
const helpersPath = path.join(dir, 'listSqlHelpers.ts')
const typesPath = path.join(dir, 'listSqlExtensionTypes.ts')
const TYPE_NAMES = new Set(['ListSqlClause', 'ListSqlContext', 'ListFilterDefinition', 'ListSqlExtension'])
const KEEP = new Set(['ListSqlExtensions', 'listSqlExtensions', 'listSqlExtensionForKind'])

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
const src = fs.readFileSync(srcPath, 'utf8')
const sf = parse(srcPath, src)

function declName(stmt) {
  if (ts.isVariableStatement(stmt)) return stmt.declarationList.declarations[0].name.getText()
  if (stmt.name) return stmt.name.getText()
  return undefined
}

const imports = []
const typeStmts = []
const helperStmts = []
const keepStmts = []
let header = ''
for (const stmt of sf.statements) {
  if (ts.isImportDeclaration(stmt)) { imports.push(stmt); continue }
  const name = declName(stmt)
  const full = src.slice(stmt.getFullStart(), stmt.getEnd())
  if (TYPE_NAMES.has(name)) typeStmts.push(full)
  else if (KEEP.has(name)) keepStmts.push(full)
  else helperStmts.push({ name, full })
}
// The module header comment rides on the first helper's leading trivia.
const headerMatch = helperStmts[0].full.match(/^\s*(\/\*\*\n \* Declared list-SQL extensions[\s\S]*?\*\/)\n/)
if (headerMatch) {
  header = headerMatch[1]
  helperStmts[0].full = helperStmts[0].full.replace(headerMatch[1], '')
}
const exportIt = (text) => text.replace(/^(\s*(?:\/\*\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*)(?!export )((?:async\s+)?(?:function|const|type)\b)/, '$1export $2')

function importEntries(decl) {
  const clause = decl.importClause
  const entries = []
  if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    for (const el of clause.namedBindings.elements) entries.push({ text: el.getText(), local: el.name.getText(), typeOnly: el.isTypeOnly || !!clause.isTypeOnly })
  }
  return entries
}
const importList = imports.map((decl) => ({ from: decl.moduleSpecifier.getText().slice(1, -1), entries: importEntries(decl) }))

function usedIn(text, local) { return new RegExp(`(?<![\\w$.])${local.replace(/\$/g, '\\$')}(?![\\w$])`).test(text) }

function render(modules) {
  return modules.map((m) => `import { ${m.entries.map((e) => e.text.replace(/^type /, '').replace(/^/, e.typeOnly ? 'type ' : '')).join(', ')} } from '${m.from}'`).join('\n')
}
function neededImports(body, skipFrom) {
  const out = []
  for (const m of importList) {
    if (skipFrom.includes(m.from)) continue
    const entries = m.entries.filter((e) => usedIn(body, e.local))
    if (entries.length) out.push({ from: m.from, entries })
  }
  return out
}

// listSqlExtensionTypes.ts
const typesBody = typeStmts.map((t) => exportIt(t).replace(/^export export /, 'export ')).join('\n')
const typeImports = neededImports(typesBody, [])
const typesFile = `${render(typeImports)}\n${typesBody.replace(/^\n+/, '\n')}\n`

// listSqlHelpers.ts: merge imports into the existing file text.
const helpersSrc = fs.readFileSync(helpersPath, 'utf8')
const helpersSf = parse(helpersPath, helpersSrc)
const helperBodyRaw = helperStmts.map((h) => exportIt(h.full)).join('')
const helperImportsNeeded = neededImports(helperBodyRaw + typesBody, ['./listSqlHelpers'])
const existing = new Map()
let lastImportEnd = 0
for (const stmt of helpersSf.statements) {
  if (!ts.isImportDeclaration(stmt)) continue
  lastImportEnd = stmt.getEnd()
  existing.set(stmt.moduleSpecifier.getText().slice(1, -1), { stmt, entries: importEntries(stmt) })
}
const helperLocals = new Set([...existing.values()].flatMap((v) => v.entries.map((e) => e.local)))
let helpersOut = helpersSrc
const newLines = []
const edits = []
for (const m of helperImportsNeeded) {
  const have = existing.get(m.from)
  const add = m.entries.filter((e) => !helperLocals.has(e.local))
  if (!add.length) continue
  if (have && have.stmt.importClause?.namedBindings && ts.isNamedImports(have.stmt.importClause.namedBindings)) {
    const nb = have.stmt.importClause.namedBindings
    const text = nb.elements.map((e) => e.getText()).concat(add.map((e) => (e.typeOnly ? `type ${e.text.replace(/^type /, '')}` : e.text))).join(', ')
    edits.push({ start: nb.getStart(), end: nb.getEnd(), text: `{ ${text} }` })
  } else newLines.push(render([{ from: m.from, entries: add }]))
}
// Types the helpers use come from the types module.
const typeUse = [...TYPE_NAMES].filter((n) => usedIn(helperBodyRaw, n))
if (typeUse.length) newLines.push(`import type { ${typeUse.join(', ')} } from './listSqlExtensionTypes'`)
for (const e of edits.sort((a, b) => b.start - a.start)) helpersOut = helpersOut.slice(0, e.start) + e.text + helpersOut.slice(e.end)
const insertAt = helpersOut.indexOf('\n', helpersOut.lastIndexOf("from '", helpersOut.indexOf('\n\n')) ) // after import block
const importBlockEnd = (() => {
  const re = /^import [^\n]*\n/gm
  let end = 0
  let m
  while ((m = re.exec(helpersOut))) end = m.index + m[0].length
  return end
})()
void insertAt; void lastImportEnd
helpersOut = helpersOut.slice(0, importBlockEnd) + newLines.map((l) => `${l}\n`).join('') + helpersOut.slice(importBlockEnd)
helpersOut = helpersOut.trimEnd() + '\n' + helperBodyRaw.replace(/^\n+/, '\n')

// listSqlExtensions.ts
const keepBody = keepStmts.join('')
const movedNames = helperStmts.map((h) => h.name).filter(Boolean)
const fromHelpers = movedNames.filter((n) => usedIn(keepBody, n))
const keepImportsRaw = neededImports(keepBody, ['./listSqlHelpers'])
const origHelpers = importList.find((m) => m.from === './listSqlHelpers')
const helperEntries = [...(origHelpers?.entries ?? []).filter((e) => usedIn(keepBody, e.local)), ...fromHelpers.filter((n) => !origHelpers?.entries.some((e) => e.local === n)).map((n) => ({ text: n, local: n, typeOnly: /^[A-Z]/.test(n) && helperStmts.find((h) => h.name === n)?.full.includes('type ' + n) }))]
const typeUseKeep = [...TYPE_NAMES].filter((n) => usedIn(keepBody, n))
const outImports = [...keepImportsRaw, ...(helperEntries.length ? [{ from: './listSqlHelpers', entries: helperEntries }] : [])]
const keepFile = `${render(outImports)}\n${typeUseKeep.length ? `import type { ${typeUseKeep.join(', ')} } from './listSqlExtensionTypes'\n` : ''}\n${header}\n${keepBody.replace(/^\n+/, '\n')}`

console.log(`types: ${typeStmts.length}, helpers: ${helperStmts.length} (${helperBodyRaw.length} bytes), kept: ${keepStmts.length}`)
if (write) {
  fs.writeFileSync(typesPath, typesFile)
  fs.writeFileSync(helpersPath, helpersOut)
  fs.writeFileSync(srcPath, keepFile)
  console.log('written; run tsc, fix imports by hand if any, eslint --fix')
}
