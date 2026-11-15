#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 58 (X#8): moves preload's renderer -> main channels into the one channel table,
 * src/platform/ipcChannels.ts, a domain (the channel's prefix before `:` or `-`) at a time.
 * For every `invokeIpc('ch', ...args) as Promise<T>` in electron/preload.ts it writes the row
 * `'ch': invoke<T>()(validators)` (each argument's validator from its type: the parameter's
 * written type when the argument is a parameter, the checker's otherwise) and drops the cast;
 * `ipcRenderer.send|sendSync('ch', ...)` becomes `sendIpc|sendSyncIpc('ch', ...)` with a
 * `message()` row. The table's type imports are recomputed from preload's imports and aliases.
 *
 *   node scripts/dev/codemods/58-ipc-channel-table.mjs --domain vault,index          # dry run
 *   node scripts/dev/codemods/58-ipc-channel-table.mjs --domain vault,index --write
 *   node scripts/dev/codemods/58-ipc-channel-table.mjs --all --write
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const preloadFile = path.join(repoRoot, 'electron/preload.ts')
const tableFile = path.join(repoRoot, 'src/platform/ipcChannels.ts')
const argv = process.argv.slice(2)
const write = argv.includes('--write')
const all = argv.includes('--all')
const domainArg = argv[argv.indexOf('--domain') + 1]
const domains = new Set(argv.includes('--domain') ? domainArg.split(',') : [])
const domainOf = (channel) => channel.split(/[:-]/u)[0]
const wanted = (channel) => all || domains.has(domainOf(channel))

const program = ts.createProgram([preloadFile], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, types: ['node'] })
const checker = program.getTypeChecker()
const source = program.getSourceFile(preloadFile)
const text = source.text

const printType = (type, node) => checker.typeToString(type, node, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope)
const isNullish = (type) => (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) !== 0

/** The written type of `arg` when it is a parameter of the enclosing function, without `| undefined`. */
function writtenType(arg) {
  if (!ts.isIdentifier(arg)) return null
  const symbol = checker.getSymbolAtLocation(arg)
  const declaration = symbol?.valueDeclaration
  if (!declaration || !ts.isParameter(declaration) || !declaration.type) return null
  const node = declaration.type
  if (ts.isUnionTypeNode(node)) {
    const kept = node.types.filter((member) => !['undefined', 'null'].includes(member.getText(source)))
    return kept.map((member) => member.getText(source)).join(' | ')
  }
  return node.getText(source)
}

let unchecked = 0
function validatorFor(arg) {
  const type = checker.getTypeAtLocation(arg)
  const parts = type.isUnion() ? type.types : [type]
  const hasUndefined = parts.some((part) => part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))
  const hasNull = parts.some((part) => part.flags & ts.TypeFlags.Null)
  const rest = parts.filter((part) => !isNullish(part))
  const restText = () => writtenType(arg) ?? rest.map((part) => printType(part, arg)).join(' | ')
  let inner
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return 'v.unknown'
  if (rest.length > 0 && rest.every((part) => part.flags & ts.TypeFlags.BooleanLike)) inner = 'v.boolean'
  else if (rest.length > 0 && rest.every((part) => part.isStringLiteral() || part.isNumberLiteral())) inner = `v.oneOf(${rest.map((part) => JSON.stringify(part.value).replaceAll('"', "'")).join(', ')})`
  else if (rest.length === 1 && rest[0].flags & ts.TypeFlags.StringLike) inner = 'v.string'
  else if (rest.length === 1 && rest[0].flags & ts.TypeFlags.NumberLike) inner = 'v.number'
  else if (rest.length > 0 && rest.every((part) => checker.isArrayType(part) || checker.isTupleType(part))) inner = `v.array<${restText()}>()`
  else if (rest.length === 1 && rest[0].getSymbol()?.getName() === 'Uint8Array') inner = 'v.bytes'
  else if (rest.length > 0 && rest.every((part) => part.flags & ts.TypeFlags.Object && !checker.isArrayType(part))) inner = `v.object<${restText()}>()`
  else {
    unchecked += 1
    return 'v.unknown'
  }
  if (hasNull) inner = `v.nullable(${inner})`
  if (hasUndefined) inner = `v.optional(${inner})`
  return inner
}

const rows = new Map()
const edits = []
const visit = (node) => {
  if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteral(node.arguments[0])) {
    const callee = node.expression.getText(source)
    const channel = node.arguments[0].text
    const kind = callee === 'invokeIpc' ? 'invoke' : callee === 'ipcRenderer.send' || callee === 'ipcRenderer.sendSync' ? 'message' : null
    if (kind && wanted(channel)) {
      const validators = node.arguments.slice(1).map(validatorFor)
      let result = kind === 'invoke' ? 'unknown' : callee === 'ipcRenderer.sendSync' ? 'unknown' : 'void'
      const parent = node.parent
      if (kind === 'invoke' && ts.isAsExpression(parent) && ts.isTypeReferenceNode(parent.type) && parent.type.typeName.getText(source) === 'Promise') {
        result = parent.type.typeArguments[0].getText(source)
        edits.push({ start: parent.getStart(source), end: parent.getEnd(), text: node.getText(source) })
      } else if (kind === 'message') {
        edits.push({ start: node.expression.getStart(source), end: node.expression.getEnd(), text: callee === 'ipcRenderer.send' ? 'sendIpc' : 'sendSyncIpc' })
      }
      const row = `  '${channel}': ${kind}<${result}>()(${validators.join(', ')}),`
      const previous = rows.get(channel)
      // Two calls of one channel (an optional argument left out, a narrower cast): the fuller row wins.
      if (!previous || row.length > previous.row.length) rows.set(channel, { row, domain: domainOf(channel) })
    }
  }
  ts.forEachChild(node, visit)
}
visit(source)

// Type names used by the rows, resolved from preload's imports and `type X = import(...)` aliases.
const importOf = new Map()
const toTable = (specifier) => path.relative(path.dirname(tableFile), path.resolve(path.dirname(preloadFile), specifier)).replace(/^(?!\.)/u, './')
for (const statement of source.statements) {
  if (ts.isImportDeclaration(statement) && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)) {
    for (const element of statement.importClause.namedBindings.elements) importOf.set(element.name.text, { from: toTable(statement.moduleSpecifier.text), name: (element.propertyName ?? element.name).text })
  }
  if (ts.isTypeAliasDeclaration(statement) && ts.isImportTypeNode(statement.type) && statement.type.qualifier) {
    const argument = statement.type.argument
    if (ts.isLiteralTypeNode(argument) && ts.isStringLiteral(argument.literal)) importOf.set(statement.name.text, { from: toTable(argument.literal.text), name: statement.type.qualifier.getText(source) })
  }
}

const existing = readFileSync(tableFile, 'utf8')
const body = existing.slice(existing.indexOf('export const ipcChannels'))
const newRows = [...rows.entries()].filter(([channel]) => !body.includes(`'${channel}':`))
const byDomain = new Map()
for (const [, { row, domain }] of newRows) {
  if (!byDomain.has(domain)) byDomain.set(domain, [])
  byDomain.get(domain).push(row)
}
const inserted = [...byDomain.entries()].map(([domain, list]) => `  // ${domain}\n${list.join('\n')}`).join('\n')
let nextBody = body.replace(/\n\} as const/u, `\n${inserted}\n} as const`).replaceAll(/import\('\.\.\/src\/([^']+)'\)/gu, (_match, rest) => `import('${toTable(`../src/${rest}`)}')`)

const builtins = new Set(['Promise', 'Array', 'Record', 'Uint8Array', 'Partial', 'Pick', 'Omit', 'Readonly', 'ReadonlyArray', 'Error', 'Exclude', 'Extract', 'NonNullable', 'Awaited', 'ArrayBuffer', 'Date', 'Map', 'Set'])
const used = new Set([...nextBody.matchAll(/(?<![.'"\w])([A-Z][A-Za-z0-9]*)\b/gu)].map((match) => match[1]).filter((name) => !builtins.has(name)))
const head = existing.slice(0, existing.indexOf('export const ipcChannels'))
const keptHead = splitLines(head).filter((line) => !line.startsWith('import type ')).join('\n')
const imports = new Map()
const addImport = (from, name) => {
  if (!imports.has(from)) imports.set(from, [])
  imports.get(from).push(name)
}
const unresolved = []
for (const name of used) {
  if (name.length === 1 || new RegExp(`(?:type|interface) ${name}\\b`, 'u').test(keptHead + nextBody)) continue
  const found = importOf.get(name)
  if (!found) { unresolved.push(name); continue }
  addImport(found.from, found.name === name ? name : `${found.name} as ${name}`)
}
for (const line of splitLines(head).filter((l) => l.startsWith('import type '))) {
  const match = line.match(/^import type \{ (.+) \} from '([^']+)'$/u)
  if (!match) continue
  for (const name of match[1].split(', ')) if (used.has(name.split(' as ').pop()) && !importOf.has(name.split(' as ').pop())) addImport(match[2], name)
}
const importLines = [...imports.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([from, names]) => `import type { ${[...new Set(names)].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from '${from}'`)
const runtimeImportEnd = keptHead.indexOf('\n', keptHead.indexOf("from './ipcContract'")) + 1
const nextTable = `${keptHead.slice(0, runtimeImportEnd)}${importLines.join('\n')}\n${keptHead.slice(runtimeImportEnd).replace(/^\n*/u, '\n')}${nextBody}`

let nextPreload = text
for (const edit of edits.sort((a, b) => b.start - a.start)) nextPreload = nextPreload.slice(0, edit.start) + edit.text + nextPreload.slice(edit.end)

console.log(`${newRows.length} new rows (${rows.size} matched), ${edits.length} preload edits, ${unchecked} unchecked arguments`)
if (unresolved.length) console.log(`unresolved type names: ${unresolved.join(' ')}`)
if (write) {
  writeFileSync(tableFile, nextTable)
  writeFileSync(preloadFile, nextPreload)
} else {
  console.log(newRows.slice(0, 12).map(([, { row }]) => row).join('\n'))
}
