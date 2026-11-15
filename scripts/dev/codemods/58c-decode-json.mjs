#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 58c / CH21: `JSON.parse(x) as T` becomes `decodeJsonOrThrow(x, guard)`.
 * Automatic only where the guard is exact or a container check the consumer already narrows:
 * `Record<string, unknown>` (guard `isRecord`), an object type whose every field is optional
 * `unknown` (guard `isRecord`), and `Partial<X>` (decoded as a record; the consumer's own
 * field checks narrow it). Every other type is listed and left for a hand-written guard.
 *
 *   node scripts/dev/codemods/58c-decode-json.mjs [--write] [--show <n>] [<path prefix>...]
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import ts from 'typescript'
import { jsonParseCastSites } from '../../lib/jsonParseCasts.mjs'

const args = process.argv.slice(2)
const write = args.includes('--write')
const showAt = args.indexOf('--show')
const show = showAt >= 0 ? Number(args[showAt + 1]) : 3
const prefixes = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--show')

/** @param {ts.TypeNode} type @param {ts.SourceFile} file */
function automaticGuard(type, file) {
  const text = type.getText(file).replace(/\s+/gu, ' ')
  if (text === 'Record<string, unknown>') return 'isRecord'
  const partial = /^Partial<([\w.]+)>$/u.exec(text)
  if (partial) return `isPartialRecord<${partial[1]}>`
  if (ts.isTypeLiteralNode(type) && type.members.length > 0 && type.members.every((m) => ts.isPropertySignature(m) && m.questionToken && m.type?.kind === ts.SyntaxKind.UnknownKeyword)) return 'isRecord'
  return undefined
}

/** Relative import specifier of a src/domain module from a file. */
function specifier(rel, target) {
  let spec = relative(dirname(rel), target)
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

function withImports(text, rel, names) {
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  let out = text
  const wanted = [
    ['isRecord', 'src/domain/unknownText'],
    ['decodeJsonOrThrow', 'src/domain/jsonDecode'],
    ['isPartialRecord', 'src/domain/jsonDecode'],
  ]
  const lines = []
  for (const [name, target] of wanted) {
    if (!names.has(name)) continue
    const spec = specifier(rel, target)
    if (!new RegExp(`\\b${name}\\b`, 'u').test(splitLines(text).filter((l) => !l.startsWith('import ')).join('\n'))) continue
    const existing = file.statements.find((s) => ts.isImportDeclaration(s) && s.moduleSpecifier.getText(file).slice(1, -1) === spec)
    if (existing?.importClause?.namedBindings && ts.isNamedImports(existing.importClause.namedBindings)) {
      const bindings = existing.importClause.namedBindings
      if (bindings.elements.some((e) => e.name.text === name)) continue
      out = out.replace(bindings.getText(file), `{ ${[...bindings.elements.map((e) => e.getText(file)), name].join(', ')} }`)
      continue
    }
    if (new RegExp(`\\bimport\\b[^;]*\\b${name}\\b[^;]*from`, 'u').test(text)) continue
    lines.push(`import { ${name} } from '${spec}'`)
  }
  let insertAt = 0
  const after = ts.createSourceFile(rel, out, ts.ScriptTarget.Latest, true)
  for (const stmt of after.statements) if (ts.isImportDeclaration(stmt)) insertAt = stmt.getEnd()
  if (lines.length > 0) out = insertAt ? `${out.slice(0, insertAt)}\n${lines.join('\n')}${out.slice(insertAt)}` : `${lines.join('\n')}\n${out}`
  return out
}

const files = splitLines(execFileSync(gitBin, ['ls-files', 'src', 'electron'], { encoding: 'utf8' })).filter((f) => /\.tsx?$/u.test(f) && (prefixes.length === 0 || prefixes.some((p) => f.startsWith(p))))
let changed = 0
let left = 0
let shown = 0
for (const rel of files) {
  const text = readFileSync(rel, 'utf8')
  const sites = jsonParseCastSites(text, rel)
  if (sites.length === 0) continue
  const edits = []
  for (const { call, cast, file } of sites) {
    const guard = automaticGuard(cast.type, file)
    const line = file.getLineAndCharacterOfPosition(cast.getStart(file)).line + 1
    if (!guard || call.arguments.length !== 1) {
      left += 1
      console.log(`left  ${rel}:${line}  ${cast.type.getText(file).replace(/\s+/gu, ' ').slice(0, 70)}`)
      continue
    }
    edits.push({ start: cast.getStart(file), end: cast.getEnd(), text: `decodeJsonOrThrow(${call.arguments[0].getText(file)}, ${guard})` })
    if (shown < show) {
      shown += 1
      console.log(`- ${cast.getText(file).replace(/\s+/gu, ' ').slice(0, 120)}\n+ ${edits.at(-1).text.slice(0, 120)}`)
    }
  }
  if (edits.length === 0) continue
  let out = text
  for (const edit of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  out = withImports(out, rel, new Set(['isRecord', 'decodeJsonOrThrow', 'isPartialRecord']))
  changed += edits.length
  if (write) writeFileSync(rel, out)
}
console.log(`${write ? 'rewrote' : 'would rewrite'} ${changed} sites; ${left} left for a hand guard`)
