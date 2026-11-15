// Splits src/services/modelRequest.ts into one module per backend by a name -> module table.
// Usage: node scripts/dev/codemods/split-model-request.mjs [--list] [--dry-run]
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { keywordAfterLeadingComments } from '../../lib/textTails.mjs'

const declarationKeyword = /(?:async function\*?|function\*?|const|type)\b/y

const root = process.cwd()
const dir = path.join(root, 'src/services')
const sourcePath = path.join(dir, 'modelRequest.ts')
const text = fs.readFileSync(sourcePath, 'utf8')
const sf = ts.createSourceFile(sourcePath, text, ts.ScriptTarget.Latest, true)
const args = new Set(process.argv.slice(2))

const statements = []
const imports = []
for (const node of sf.statements) {
  if (ts.isImportDeclaration(node)) { imports.push(node); continue }
  const names = []
  if (ts.isFunctionDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) names.push(node.name.text)
  else if (ts.isVariableStatement(node)) for (const d of node.declarationList.declarations) names.push(d.name.text)
  else if (ts.isExportDeclaration(node)) names.push('<export-clause>')
  statements.push({ node, names, start: node.getFullStart(), end: node.end, text: text.slice(node.getFullStart(), node.end) })
}
if (args.has('--list')) {
  for (const s of statements) process.stdout.write(`${sf.getLineAndCharacterOfPosition(s.node.getStart()).line + 1} ${s.names.join(",")}\n`)
  process.exit(0)
}

const table = JSON.parse(fs.readFileSync(path.join(root, 'scripts/dev/codemods/split-model-request.table.json'), 'utf8'))
const moduleOf = new Map()
for (const [mod, names] of Object.entries(table)) for (const n of names) moduleOf.set(n, mod)
const home = 'modelRequest'
const targets = new Map()
for (const s of statements) {
  const key = s.names[0]
  const mod = moduleOf.get(key) ?? home
  if (!targets.has(mod)) targets.set(mod, [])
  targets.get(mod).push(s)
}
const declaredIn = new Map()
for (const [mod, list] of targets) for (const s of list) for (const n of s.names) declaredIn.set(n, mod)

const idsIn = (code) => {
  const f = ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest, true)
  const out = new Set()
  const walk = (n) => { if (ts.isIdentifier(n)) out.add(n.text); ts.forEachChild(n, walk) }
  walk(f)
  return out
}

const files = new Map()
for (const [mod, list] of targets) {
  const body = list.map((s) => s.text).join('')
  const used = idsIn(body)
  const lines = []
  for (const imp of imports) {
    const clause = imp.importClause
    const spec = imp.moduleSpecifier.text
    const kept = []
    const typeOnly = clause.isTypeOnly
    let def = null
    if (clause.name && used.has(clause.name.text)) def = clause.name.text
    const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements.filter((e) => used.has(e.name.text)) : []
    if (!def && named.length === 0) continue
    const items = named.map((e) => e.getText())
    lines.push(`import ${typeOnly ? 'type ' : ''}${[def, items.length ? `{ ${items.join(', ')} }` : null].filter(Boolean).join(', ')} from '${spec}'`)
  }
  const cross = new Map()
  for (const id of used) {
    const owner = declaredIn.get(id)
    if (owner && owner !== mod) { if (!cross.has(owner)) cross.set(owner, []); cross.get(owner).push(id) }
  }
  for (const [owner, ids] of cross) lines.push(`import { ${ids.sort().join(', ')} } from './${owner}'`)
  files.set(mod, { lines, body, cross })
}
// names that other modules import must be exported
const needExport = new Set()
for (const { cross } of files.values()) for (const ids of cross.values()) for (const id of ids) needExport.add(id)
for (const [mod, f] of files) {
  let body = f.body
  for (const s of targets.get(mod)) {
    const key = s.names[0]
    if (!needExport.has(key) || /^\s*(\/\*[\s\S]*?\*\/\s*|\/\/.*\n\s*)*export\b/.test(s.text)) continue
  }
  // add `export` to the declaration keyword of each needed statement
  body = targets.get(mod).map((s) => {
    let t = s.text
    if (s.names.some((n) => needExport.has(n)) && !/\bexport\s+(async\s+)?(function|const|type)/.test(t.slice(0, t.search(/\b(async function|function|const|type)\b/) + 14))) {
      const at = keywordAfterLeadingComments(t, declarationKeyword)
      if (at >= 0) t = `${t.slice(0, at)}export ${t.slice(at)}`
    }
    return t
  }).join('')
  f.final = `${f.lines.join('\n')}\n${body.replace(/^\n+/, '\n')}`
  if (!f.final.endsWith('\n')) f.final += '\n'
}
for (const [mod, f] of files) {
  const out = path.join(dir, `${mod}.ts`)
  console.log(mod, f.final.length, 'chars')
  if (!args.has('--dry-run')) fs.writeFileSync(out, f.final)
}
