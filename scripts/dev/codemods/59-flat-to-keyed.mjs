#!/usr/bin/env node
/**
 * Item 59: one family of flat per-kind names (`taskById`, `noteById`, ...) becomes a keyed member
 * (`byId.task`). Names come from kinds/*.kind.toml. Uses the TypeScript checker so only members of a
 * "bag" type (an interface or type literal declaring >= --min-kinds of the family) are converted;
 * narrow contexts keep their flat names.
 *
 *   node scripts/dev/codemods/59-flat-to-keyed.mjs --template '{kind}ById' --key byId           dry run
 *   node scripts/dev/codemods/59-flat-to-keyed.mjs --template '{kind}ById' --key byId --write   apply
 *   --template 'filtered{Kind}ListRows' --key rows     {kind} is the kind id, {Kind} capitalised
 *   --map-type RecordsById --map-module src/domain/workspaceObjects
 *       the shared map type, declared by hand before the run. A bag's members become one `byId: RecordsById`
 *       (`Pick<RecordsById, 'task' | ...>` when the bag names only some kinds; `Partial<...>` around it when
 *       they are optional). The dense shell bag (makeAppShellComposites.ts) gets a declared member: the family's
 *       strings leave `UndeclaredShellField`, `i.taskById` becomes `i.byId.task`, and the literal
 *       `compositeInput` in AppShellInner.tsx passes `byId`.
 *   --dense-off  leave the dense shell bag alone (a family it does not hold)
 *
 * Rewrites (all decided from the checker, never from text):
 *   type members   a, b, c: T          -> one `byId: { task: T, ... }` at the first member (markers kept)
 *   object literal { taskById, x: e }  -> `byId: { task: taskById, x: e }` when the contextual type is a bag
 *   destructuring  { taskById: t }     -> `{ byId: { task: t } }` (1 to min-kinds - 1 names: local names kept)
 *   destructuring  { a, ...>= min-kinds names } -> `{ byId }`, each local's references become `byId.task`
 *                  (a shorthand `{ taskById }` becomes `taskById: byId.task`; listed if `byId` is taken in scope)
 *   literal whose every value is `<x>.byId.<same kind>` collapses to `byId: <x>.byId` (or `byId`)
 *   property read  ctx.taskById        -> ctx.byId.task
 * Left alone and listed: string literals, vi.mock factories, member names in `keyof`/`Pick` strings.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const scriptRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const require = createRequire(import.meta.url)
const ts = require(path.join(scriptRepo, 'node_modules', 'typescript'))

const args = process.argv.slice(2)
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d)
/** The project it runs on (a test's fixture); default this repo. */
const repoRoot = path.resolve(flag('--root', scriptRepo))
const write = args.includes('--write')
const template = flag('--template', '{kind}ById')
const keyName = flag('--key', 'byId')
const mapType = flag('--map-type', '')
const mapModule = flag('--map-module', '')
const denseType = args.includes('--dense-off') ? '' : mapType
const minKinds = Number(flag('--min-kinds', '4'))
const tsconfig = flag('--project', 'tsconfig.app.json')

export function kindNames(root = repoRoot) {
  const dir = path.join(root, 'kinds')
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.kind.toml'))
    .map((f) => /^kind\s*=\s*"([a-z]+)"/mu.exec(fs.readFileSync(path.join(dir, f), 'utf8'))?.[1])
    .filter(Boolean)
    .sort()
}

const kinds = kindNames()
const capitalised = (k) => `${k[0].toUpperCase()}${k.slice(1)}`
const flatToKind = new Map(kinds.map((k) => [template.replaceAll('{kind}', k).replaceAll('{Kind}', capitalised(k)), k]))
const DENSE_FILE = 'src/app/makeAppShellComposites.ts'
const DENSE_LITERAL_FILE = 'src/app/AppShellInner.tsx'

const cfgPath = path.join(repoRoot, tsconfig)
const cfg = ts.getParsedCommandLineOfConfigFile(cfgPath, { incremental: false, tsBuildInfoFile: undefined }, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')) },
})
const program = ts.createProgram({ rootNames: cfg.fileNames, options: { ...cfg.options, incremental: false, composite: false, tsBuildInfoFile: undefined } })
const checker = program.getTypeChecker()

const isBagDecl = (decl) => {
  if (!decl || !ts.isPropertySignature(decl)) return false
  return bagSigs.has(decl)
}
// 1. bag declarations: PropertySignature groups with >= minKinds family members.
const bagSigs = new Set()
for (const sf of program.getSourceFiles()) {
  if (sf.isDeclarationFile || sf.fileName.includes('node_modules')) continue
  const visit = (n) => {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n)) {
      const hits = n.members.filter((m) => ts.isPropertySignature(m) && ts.isIdentifier(m.name) && flatToKind.has(m.name.text))
      if (new Set(hits.map((m) => m.name.text)).size >= minKinds) for (const h of hits) bagSigs.add(h)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
}
const declsOf = (type, name) => {
  const out = []
  for (const t of type.isUnion() ? type.types : [type]) {
    const p = t.getProperty(name)
    if (p?.declarations) out.push(...p.declarations)
  }
  return out
}

/** edits: {start,end,text|fn,kind} per file */
const perFile = new Map()
const report = { counts: {}, byRole: {}, undecided: [], strings: [], mocks: [], unflattened: [], groups: 0 }
const bump = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n }
const edits = (sf) => { let e = perFile.get(sf.fileName); if (!e) perFile.set(sf.fileName, (e = [])); return e }
const rel = (f) => path.relative(repoRoot, f).replaceAll('\\', '/')

function trailingComment(sf, member) {
  // optional comma, then a same-line comment
  let end = member.end
  if (sf.text[end] === ',' || sf.text[end] === ';') end += 1
  const cr = ts.getTrailingCommentRanges(sf.text, end)?.[0]
  return { removeEnd: cr ? cr.end : end, comment: cr ? sf.text.slice(cr.pos, cr.end) : '' }
}
const lineIndent = (sf, pos) => {
  const ls = sf.text.lastIndexOf('\n', pos - 1) + 1
  return /^[ \t]*/u.exec(sf.text.slice(ls))[0]
}

/** a group: members that all become entries of one `byId: { kind: value }` */
function addGroup(sf, container, items, { sep, role, nameOf, valueOf, endSep = '' }) {
  // items: nodes in the same container; first replaced, rest removed
  const first = items[0]
  const indent = lineIndent(sf, first.getStart(sf))
  const inner = indent + '  '
  const e = edits(sf)
  const parts = items.map((m) => ({ m, ...trailingComment(sf, m) }))
  const text = (render) => {
    if (role === 'type member' && mapType) {
      const names = items.map(nameOf)
      const covers = kinds.every((k) => names.includes(k))
      const picked = covers ? mapType : `Pick<${mapType}, ${names.map((n) => `'${n}'`).join(' | ')}>`
      const optional = items.some((m) => m.questionToken)
      if (optional && !items.every((m) => m.questionToken)) throw new Error(`${sf.fileName}: a bag mixes optional and required ${keyName} members`)
      return `${keyName}: ${optional ? `Partial<${picked}>` : picked}`
    }
    const rendered = parts.map((p) => ({ p, kind: nameOf(p.m), value: render(valueOf(p.m)) }))
    if (role === 'object literal') {
      // Every value is the same map's own entry: pass the map.
      const prefixes = new Set(rendered.map(({ kind, value }) => (value.endsWith(`${keyName}.${kind}`) ? value.slice(0, -`${keyName}.${kind}`.length) : null)))
      const [prefix] = prefixes
      if (prefixes.size === 1 && prefix !== null && /^(?:[\w$.]*\.)?$/u.test(prefix)) {
        return prefix === '' ? `${keyName}${endSep}` : `${keyName}: ${prefix}${keyName}${endSep}`
      }
    }
    const lines = rendered.map(({ p, kind, value }) => `${inner}${kind}${p.m.questionToken ? '?' : ''}: ${value}${sep}${p.comment ? ' ' + p.comment : ''}`)
    return `${keyName}: {\n${lines.join('\n')}\n${indent}}${endSep}`
  }
  e.push({ start: first.getStart(sf), end: parts[0].removeEnd, group: true, text, nodes: items.map((m) => valueOf(m)), role })
  for (const p of parts.slice(1)) {
    // own-line member: remove whole lines (a comment on the line above it survives);
    // inline member: remove from the end of the previous sibling
    const ms = p.m.getStart(sf)
    const ls = sf.text.lastIndexOf('\n', ms - 1) + 1
    if (/^[ \t]*$/u.test(sf.text.slice(ls, ms))) {
      const nl = sf.text[p.removeEnd] === '\n' ? 1 : 0
      e.push({ start: ls, end: p.removeEnd + nl, text: () => '', remove: true })
    } else {
      const idx = (container.members ?? container.properties).indexOf(p.m)
      const prev = (container.members ?? container.properties)[idx - 1]
      e.push({ start: prev ? trailingComment(sf, prev).removeEnd : p.m.getFullStart(), end: p.removeEnd, text: () => '', remove: true })
    }
  }
  report.groups += 1
  for (const p of parts) { bump(report.counts, flatToKind.get(p.m.name.text ?? p.m.name.getText(sf)) ?? '?'); bump(report.byRole, role) }
}

const denseMembers = new Set()

/** Every identifier of `sf` that refers to one of the binding elements' locals. */
function localReferences(sf, symbols) {
  const out = []
  const walk = (node) => {
    if (ts.isIdentifier(node) && !ts.isBindingElement(node.parent)) {
      const shorthand = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      const sym = shorthand ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)
      if (sym && symbols.has(sym)) out.push({ node, sym, shorthand })
    }
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return out
}

/** True when `keyName` already means something at one of the references (or in the destructuring's own pattern). */
function referencesTakeKey(sf, pattern, hits) {
  if (pattern.elements.some((el) => el.name.getText(sf) === keyName)) return true
  const symbols = new Set(hits.map((el) => checker.getSymbolAtLocation(el.name)))
  return localReferences(sf, symbols).some(({ node }) => checker.resolveName(keyName, node, ts.SymbolFlags.Value, false))
}

function rewriteReferences(sf, unflattened, groupedShorthand) {
  for (const { node, sym, shorthand } of localReferences(sf, new Set(unflattened.keys()))) {
    if (shorthand && denseMembers.has(node.parent)) continue
    const access = `${keyName}.${unflattened.get(sym)}`
    const kept = shorthand && !groupedShorthand.has(node.parent)
    edits(sf).push({ start: node.getStart(sf), end: node.end, text: () => (kept ? `${node.text}: ${access}` : access) })
    bump(report.byRole, 'local reference')
  }
}

for (const sf of program.getSourceFiles()) {
  if (sf.isDeclarationFile || sf.fileName.includes('node_modules')) continue
  const file = rel(sf.fileName)
  const isTest = /\.test\.[tj]sx?$/u.test(file)
  const grouped = new Set()
  let needsMapImport = false
  const groupedShorthand = new Set()
  /** Locals of a `{ byId }` destructuring: symbol -> kind. Their references are rewritten after the walk. */
  const unflattened = new Map()
  const visit = (n) => {
    // type members
    if ((ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n))) {
      const hits = n.members.filter((m) => bagSigs.has(m))
      if (hits.length) {
        addGroup(sf, n, hits, {
          sep: '', role: 'type member',
          nameOf: (m) => flatToKind.get(m.name.text),
          valueOf: (m) => m.type,
        })
        hits.forEach((h) => grouped.add(h))
        if (mapType) needsMapImport = true
      }
    }
    // object literals
    if (ts.isObjectLiteralExpression(n)) {
      const ctx = checker.getContextualType(n)
      const hits = []
      if (ctx) {
        for (const m of n.properties) {
          if ((ts.isShorthandPropertyAssignment(m) || ts.isPropertyAssignment(m)) && ts.isIdentifier(m.name) && flatToKind.has(m.name.text)) {
            if (declsOf(ctx, m.name.text).some(isBagDecl)) hits.push(m)
          }
        }
      }
      if (hits.length) {
        for (const m of hits) if (ts.isShorthandPropertyAssignment(m)) groupedShorthand.add(m)
        addGroup(sf, n, hits, {
          sep: ',', role: 'object literal', endSep: ',',
          nameOf: (m) => flatToKind.get(m.name.text),
          valueOf: (m) => (ts.isShorthandPropertyAssignment(m) ? m.name : m.initializer),
        })
      } else if (!ctx) {
        for (const m of n.properties) {
          if ((ts.isShorthandPropertyAssignment(m) || ts.isPropertyAssignment(m)) && ts.isIdentifier(m.name) && flatToKind.has(m.name.text))
            report.undecided.push(`${file}:${sf.getLineAndCharacterOfPosition(m.getStart(sf)).line + 1} literal member ${m.name.text} has no contextual type`)
        }
      }
    }
    // destructuring
    if (ts.isObjectBindingPattern(n)) {
      const type = checker.getTypeAtLocation(n)
      const hits = n.elements.filter((el) => {
        const nm = el.propertyName ?? el.name
        return ts.isIdentifier(nm) && flatToKind.has(nm.text) && !el.dotDotDotToken && declsOf(type, nm.text).some(isBagDecl)
      })
      const unflattenable = hits.length >= minKinds && hits.every((el) => ts.isIdentifier(el.name) && !el.initializer)
        && !referencesTakeKey(sf, n, hits)
      if (unflattenable) {
        for (const el of hits) unflattened.set(checker.getSymbolAtLocation(el.name), flatToKind.get((el.propertyName ?? el.name).text))
        const e = edits(sf)
        e.push({ start: hits[0].getStart(sf), end: hits[0].end, text: () => keyName })
        for (const el of hits.slice(1)) {
          const prevEnd = n.elements[n.elements.indexOf(el) - 1].end
          e.push({ start: prevEnd, end: el.end, text: () => '', remove: true })
        }
        report.groups += 1
        report.unflattened.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} (${hits.length} names)`)
        for (const el of hits) { bump(report.counts, flatToKind.get((el.propertyName ?? el.name).text)); bump(report.byRole, 'unflattened local') }
      } else if (hits.length) {
        if (hits.length >= minKinds) report.undecided.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} destructuring keeps local names (\`${keyName}\` is taken in scope, or a default value)`)
        const first = hits[0]
        const parts = hits.map((el) => {
          const nm = el.propertyName ?? el.name
          const kind = flatToKind.get(nm.text)
          const local = el.name.getText(sf) + (el.initializer ? ` = ${el.initializer.getText(sf)}` : '')
          return kind === el.name.getText(sf) ? local : `${kind}: ${local}`
        })
        const e = edits(sf)
        e.push({ start: first.getStart(sf), end: first.end, text: () => `${keyName}: { ${parts.join(', ')} }` })
        for (const el of hits.slice(1)) {
          const prevEnd = n.elements[n.elements.indexOf(el) - 1].end
          e.push({ start: prevEnd, end: el.end, text: () => '', remove: true })
        }
        report.groups += 1
        for (const el of hits) { bump(report.counts, flatToKind.get((el.propertyName ?? el.name).text)); bump(report.byRole, 'destructuring') }
      }
    }
    // property reads: x.taskById -> x.byId.task
    if (ts.isPropertyAccessExpression(n) && flatToKind.has(n.name.text)) {
      const sym = checker.getSymbolAtLocation(n.name)
      if (sym?.declarations?.some(isBagDecl)) {
        edits(sf).push({ start: n.name.getStart(sf), end: n.name.end, text: () => `${keyName}.${flatToKind.get(n.name.text)}` })
        bump(report.counts, flatToKind.get(n.name.text)); bump(report.byRole, 'property read')
      }
    }
    // the dense bag's reads: `i` is typed by a mapped `never` type, so the checker sees no declaration
    if (denseType && file === DENSE_FILE && ts.isPropertyAccessExpression(n) && flatToKind.has(n.name.text) && ts.isIdentifier(n.expression) && n.expression.text === 'i') {
      edits(sf).push({ start: n.name.getStart(sf), end: n.name.end, text: () => `${keyName}.${flatToKind.get(n.name.text)}` })
      bump(report.byRole, 'dense read')
    }
    // string literals naming a member
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && flatToKind.has(n.text)) {
      if (denseType && file === DENSE_FILE && ts.isLiteralTypeNode(n.parent) && ts.isUnionTypeNode(n.parent.parent) && n.parent.parent.parent.name?.text === 'UndeclaredShellField') {
        // Own line `  | 'taskById'`: the whole line goes.
        const ls = sf.text.lastIndexOf('\n', n.getStart(sf)) + 1
        const le = sf.text.indexOf('\n', n.end) + 1
        edits(sf).push({ start: ls, end: le, text: () => '', remove: true })
        bump(report.byRole, 'dense string')
      } else report.strings.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} '${n.text}'`)
    }
    // the dense bag's literal: members go, one shorthand comes
    if (denseType && file === DENSE_LITERAL_FILE && ts.isVariableDeclaration(n) && n.name.getText(sf) === 'compositeInput' && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
      const lit = n.initializer
      const hits = lit.properties.filter((m) => ts.isShorthandPropertyAssignment(m) && flatToKind.has(m.name.text))
      for (const m of hits) {
        report.denseSeen = true
        const end = sf.text[m.end] === ',' ? m.end + 1 : m.end
        edits(sf).push({ start: m.getStart(sf), end, text: () => (m === hits[0] ? `${keyName},` : ''), remove: m !== hits[0], dense: true })
        denseMembers.add(m)
      }
    }
    // vi.mock factories mentioning a flat name
    if (ts.isCallExpression(n) && /^vi\.(?:mock|doMock)$/u.test(n.expression.getText(sf)) && n.arguments[1]) {
      const t = n.arguments[1].getText(sf)
      const found = [...flatToKind.keys()].filter((k) => new RegExp(`\\b${k}\\b`, 'u').test(t))
      if (found.length) report.mocks.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${found.join(',')}`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  if (unflattened.size) rewriteReferences(sf, unflattened, groupedShorthand)
  // The module that declares the map type imports nothing.
  const declaresMap = new RegExp(`\\b(?:type|interface) ${mapType}\\b`, 'u').test(sf.text)
  if (denseType && file === DENSE_FILE) {
    const anchor = 'type AppShellCompositeInput = {\n'
    const at = sf.text.indexOf(anchor)
    if (at < 0) throw new Error('AppShellCompositeInput not found')
    edits(sf).push({ start: at + anchor.length, end: at + anchor.length, text: () => `  ${keyName}: ${denseType}\n` })
    needsMapImport = true
  }
  if (needsMapImport && !declaresMap) {
    const fromDir = path.dirname(file)
    let specifier = path.relative(fromDir, mapModule).replaceAll('\\', '/')
    if (!specifier.startsWith('.')) specifier = `./${specifier}`
    const importAt = sf.statements.find((st) => ts.isImportDeclaration(st))?.getStart(sf) ?? 0
    edits(sf).push({ start: importAt, end: importAt, text: () => `import type { ${mapType} } from '${specifier}'\n` })
  }
}

// Rendering: edits may nest (a property read inside a literal member's value).
function render(sf, start, end, list) {
  const inside = list.filter((e) => e.start >= start && e.end <= end)
  const top = inside.filter((e) => !inside.some((o) => o !== e && o.start <= e.start && o.end >= e.end && (o.start < e.start || o.end > e.end)))
  top.sort((a, b) => a.start - b.start)
  let out = ''
  let pos = start
  for (const e of top) {
    out += sf.text.slice(pos, e.start)
    if (e.group) {
      out += e.text((node) => render(sf, node.getStart(sf), node.end, list))
    } else out += e.text()
    pos = e.end
  }
  return out + sf.text.slice(pos, end)
}

const changed = []
for (const [fileName, list] of perFile) {
  const sf = program.getSourceFile(fileName)
  const next = render(sf, 0, sf.text.length, list)
  if (next !== sf.text) changed.push([fileName, next])
}

console.log(`kinds (${kinds.length}): ${kinds.join(' ')}   family: ${template} -> ${keyName}.<kind>   min kinds per bag: ${minKinds}`)
console.log(`bag declarations: ${bagSigs.size} members; files changed: ${changed.length}; groups: ${report.groups}`)
console.log('by role:', JSON.stringify(report.byRole))
console.log('by kind:', JSON.stringify(report.counts))
for (const [f, ] of changed) console.log('  ' + rel(f) + `  (${perFile.get(f).filter((e) => !e.remove).length} edits)`)
console.log(`\ndestructurings made one \`${keyName}\` (${report.unflattened.length}):`); report.unflattened.forEach((x) => console.log('  ' + x))
console.log(`undecided (${report.undecided.length}):`); report.undecided.slice(0, 60).forEach((x) => console.log('  ' + x))
console.log(`strings naming a member (${report.strings.length}):`); report.strings.slice(0, 60).forEach((x) => console.log('  ' + x))
console.log(`vi.mock factories mentioning a member (${report.mocks.length}):`); report.mocks.forEach((x) => console.log('  ' + x))
if (write) {
  for (const [f, text] of changed) fs.writeFileSync(f, text)
  console.log(`\nwrote ${changed.length} files`)
} else console.log('\ndry run: pass --write to apply')
