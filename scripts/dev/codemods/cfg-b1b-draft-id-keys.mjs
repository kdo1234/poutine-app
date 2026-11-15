#!/usr/bin/env node
// CFG-B1b-1 (S1b): a draft is keyed by its object's id. the person and project draft-key helpers
// (`<kind>DraftKey(x)`) become `x`, and their imports go. Usage: node scripts/dev/codemods/cfg-b1b-draft-id-keys.mjs [--dry]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const dry = process.argv.includes('--dry')
const NAMES = new Set(['person', 'project'].map((kind) => `${kind}DraftKey`))
const NAME_PATTERN = new RegExp([...NAMES].join('|'))
const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(entry)) out.push(p)
  }
  return out
}
let calls = 0
let files = 0
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8')
  if (!NAME_PATTERN.test(text)) continue
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const edits = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && NAMES.has(node.expression.text) && node.arguments.length === 1) {
      const arg = node.arguments[0]
      const inner = text.slice(arg.getStart(), arg.getEnd())
      const wrap = ts.isBinaryExpression(arg) || ts.isConditionalExpression(arg) ? `(${inner})` : inner
      edits.push({ start: node.getStart(), end: node.getEnd(), next: wrap })
      calls += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause?.namedBindings || !ts.isNamedImports(stmt.importClause.namedBindings)) continue
    const specs = stmt.importClause.namedBindings.elements
    const keep = specs.filter((s) => !NAMES.has(s.name.text))
    if (keep.length === specs.length) continue
    if (keep.length === 0 && !stmt.importClause.name) {
      const end = text[stmt.getEnd()] === '\n' ? stmt.getEnd() + 1 : stmt.getEnd()
      edits.push({ start: stmt.getStart(), end, next: '' })
    } else {
      edits.push({ start: stmt.importClause.namedBindings.getStart(), end: stmt.importClause.namedBindings.getEnd(), next: `{ ${keep.map((s) => s.getText()).join(', ')} }` })
    }
  }
  let out = text
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.next + out.slice(e.end)
  files += 1
  console.log(`${file}`)
  if (!dry) writeFileSync(file, out)
}
console.log(`${dry ? 'would change' : 'changed'} ${calls} calls in ${files} files`)
