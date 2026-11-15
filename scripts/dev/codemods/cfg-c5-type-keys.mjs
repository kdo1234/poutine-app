import { splitLines } from '../../lib/splitLines.mjs'
// C5, run once: reads the hand-written *ListFilters and *ListRow types and appends
// [[readModel.filters]] and [[readModel.computed]] to each kinds/<kind>.kind.toml. Also sets typeName and doc on fields.
// usage: node c5-extract-type-keys.mjs <repoRoot> [--dry-run]. Prints per-kind counts. Refuses a member type it can't map.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { stripTrailing } from '../../lib/textTails.mjs'
const root = path.resolve(process.argv[2]); const dry = process.argv.includes('--dry-run')
const require = createRequire(path.join(root, 'package.json'))
const ts = require('typescript')
const { parse } = await import(require.resolve('smol-toml'))
const file = path.join(root, 'src/services/readModel/types.ts')
const domainFile = path.join(root, 'src/domain/types.ts')
const prog = ts.createProgram([file, domainFile, path.join(root, 'src/domain/objectListConfig.ts'), path.join(root, 'src/domain/taskListFilters.ts')], { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, skipLibCheck: true, types: [] })
const ck = prog.getTypeChecker()
const decl = (sf, name) => { let r; ts.forEachChild(sf, (n) => { if ((ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) && n.name.text === name) r = n }); return r }
const P = (s) => s[0].toUpperCase() + s.slice(1)
const docOf = (sym) => ts.displayPartsToString(sym.getDocumentationComment(ck)).replace(/\s+/gu, ' ').trim()
const tomlStr = (s) => JSON.stringify(s)
function mapType(t, where) {
  const n = ck.getNonNullableType(t)
  if (n.isUnion() && n.types.every((x) => x.isStringLiteral())) return { type: 'enum', options: n.types.map((x) => x.value) }
  const s = ck.typeToString(n)
  if (s === 'string') return { type: 'string' }
  if (s === 'boolean') return { type: 'boolean' }
  if (s === 'number') return { type: 'number' }
  if (s === 'readonly string[]' || s === 'string[]') return { type: 'string[]' }
  if (s.startsWith('Readonly<Record<string, string>>')) return { type: 'record' }
  if (s.includes('{ id: string; name: string; exists: boolean; }[]')) return { type: 'ref[]' }
  if (s.includes('{ id: string; name: string; exists: boolean; }')) return { type: 'ref' }
  throw new Error(`${where}: no mapping for ${s}`)
}
const kinds = fs.readdirSync(path.join(root, 'kinds')).filter((f) => f.endsWith('.kind.toml')).map((f) => f.replace('.kind.toml', ''))
const sf = prog.getSourceFile(file); const dsf = prog.getSourceFile(domainFile)
const contextKeys = new Set(['today', 'currentUserId', 'vaultCurrentUserIds'])
// typeName per field: the hand alias a select or table field keeps its name through.
const typeNames = { 'task.status': 'TaskStatus', 'paper.layout': 'PaperLayout', 'report.trigger': 'ReportTrigger', 'report.status': 'ReportStatus', 'person.external': 'PersonExternalProvenance' }
const counts = {}
for (const kind of kinds) {
  const Kind = P(kind); const tomlPath = path.join(root, 'kinds', `${kind}.kind.toml`)
  let text = fs.readFileSync(tomlPath, 'utf8'); const raw = parse(text)
  let filters = decl(sf, `${Kind}ListFilters`); if (!filters) throw new Error(`no ${Kind}ListFilters`)
  const fType = ck.getTypeAtLocation(filters); const blocks = []
  for (const sym of fType.getProperties()) {
    const m = mapType(ck.getTypeOfSymbolAtLocation(sym, filters), `${Kind}ListFilters.${sym.name}`)
    const d = docOf(sym)
    // A view narrower than the query type (task `status`: a string filter, a fixed list in a table block).
    const fv = raw.poutineView?.filterValues?.[sym.name]; const viewOptions = Array.isArray(fv) && JSON.stringify(fv) !== JSON.stringify(m.options) ? fv : null
    blocks.push(`[[readModel.filters]]\nkey = ${tomlStr(sym.name)}\ntype = ${tomlStr(m.type)}\n${m.options ? `options = ${JSON.stringify(m.options)}\n` : ''}${viewOptions ? `viewOptions = ${JSON.stringify(viewOptions)}\n` : ''}${d ? `doc = ${tomlStr(d)}\n` : ''}${contextKeys.has(sym.name) ? 'context = true\n' : ''}`)
  }
  const row = decl(sf, `${Kind}ListRow`); const sum = decl(dsf, `${Kind}Summary`)
  const rType = ck.getTypeAtLocation(row); const sType = ck.getTypeAtLocation(sum); let computedN = 0
  const sortHand = (() => { const m = ck.getTypeAtLocation(decl(sf, 'ReadModelListSortFieldsByKind')).getProperty(kind); if (!m) return []; const t = ck.getTypeOfSymbolAtLocation(m, sf); return t.isUnion() ? t.types.map((x) => x.value) : [t.value] })()
  const fieldKeys = new Set(raw.fields.map((f) => f.key))
  for (const sym of rType.getProperties()) {
    const inSum = sType.getProperty(sym.name)
    const rt = ck.typeToString(ck.getTypeOfSymbolAtLocation(sym, row))
    const st = inSum ? ck.typeToString(ck.getTypeOfSymbolAtLocation(inSum, sum)) : null
    if (inSum && rt === st) continue
    const m = mapType(ck.getTypeOfSymbolAtLocation(sym, row), `${Kind}ListRow.${sym.name}`)
    const required = !(sym.flags & ts.SymbolFlags.Optional); const d = docOf(sym)
    const sortable = sortHand.includes(sym.name) && !fieldKeys.has(sym.name)
    blocks.push(`[[readModel.computed]]\nkey = ${tomlStr(sym.name)}\ntype = ${tomlStr(m.type)}\n${required ? 'required = true\n' : ''}${d ? `doc = ${tomlStr(d)}\n` : ''}${sortable ? 'sortable = true\n' : ''}`)
    computedN++
  }
  const declaredSort = new Set(['createdAt', 'updatedAt', ...raw.fields.filter((f) => f.sortable === true).map((f) => f.key)])
  const flagged = blocks.join('\n')
  for (const s of sortHand) if (!declaredSort.has(s) && !flagged.includes(`key = ${tomlStr(s)}\ntype = "number"\nsortable = true`) && !(rType.getProperty(s) && flagged.includes(`key = ${tomlStr(s)}`) )) { blocks.push(`[[readModel.computed]]\nkey = ${tomlStr(s)}\ntype = "number"\nsortable = true\nrowless = true\n`); computedN++ }
  // [[list.filters]] options from the hand UI type: the enum members B2's script could not see.
  const uiName = kind === 'person' ? 'PeopleListFilters' : `${Kind}ListFilters`
  const uiSf = prog.getSourceFile(path.join(root, kind === 'task' ? 'src/domain/taskListFilters.ts' : 'src/domain/objectListConfig.ts'))
  const uiDecl = decl(uiSf, uiName)
  const defaults = Object.fromEntries((raw.list?.filters ?? []).map((f) => [f.key, f.default]))
  const uiBlocks = []
  if (uiDecl && (raw.list?.filters ?? []).length) {
    for (const sym of ck.getTypeAtLocation(uiDecl).getProperties()) {
      if (sym.name === 'archive') { continue }
      const m = mapType(ck.getTypeOfSymbolAtLocation(sym, uiDecl), `${uiName}.${sym.name}`)
      const dv = defaults[sym.name]
      uiBlocks.push(`[[list.filters]]\nkey = ${tomlStr(sym.name)}\ntype = ${tomlStr(m.type)}\n${m.options ? `options = ${JSON.stringify(m.options)}\n` : ''}${dv !== undefined ? `default = ${JSON.stringify(dv)}\n` : ''}${sym.flags & ts.SymbolFlags.Optional ? 'optional = true\n' : ''}`)
    }
    text = text.replace(/\[\[list\.filters\]\]\n(?:(?!\[)[^\n]*\n)*/gu, '')
  }
  // docs and typeNames on [[fields]] lines
  const hand = ck.getTypeAtLocation(decl(dsf, `${Kind}Record`))
  const fieldsLines = splitLines(text); const edits = []
  for (let i = 0; i < fieldsLines.length; i++) {
    const m = /^key = "(\w+)"/u.exec(fieldsLines[i].trim()); if (!m) continue
    const f = raw.fields.find((x) => x.key === m[1]); if (!f) continue
    const name = typeNames[`${kind}.${f.key}`]; const sym = hand.getProperty(f.key); const d = sym ? docOf(sym) : ''
    if (name) edits.push([i + 1, `typeName = ${tomlStr(name)}`])
    if (d && !f.doc) edits.push([i + 1, `doc = ${tomlStr(d)}`])
  }
  for (const [at, line] of edits.reverse()) fieldsLines.splice(at, 0, line)
  text = stripTrailing(fieldsLines.join('\n'), '\n') + '\n' + '\n' + [...uiBlocks, ...blocks].join('\n')
  counts[kind] = { filters: fType.getProperties().length, computed: computedN, fieldEdits: edits.length }
  if (!dry) fs.writeFileSync(tomlPath, text)
}
console.log(JSON.stringify(counts))
