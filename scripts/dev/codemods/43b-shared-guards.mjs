#!/usr/bin/env node
/**
 * Item 43b / R4c (X#12, X#14): the repeated guards and small helpers get one owner each.
 * A top-level local copy whose body is the owner's rule is deleted and the file imports the
 * owner's export instead. An exported copy also moves its importers onto the owner.
 * A copy whose body says something else is left in place and listed, for a hand decision.
 *
 *   node scripts/dev/codemods/43b-shared-guards.mjs [--write]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')

/** local name -> the owner's name, its file and the bodies (spaces dropped, parameter as `v`) that mean the same. */
const guards = {
  isRecord: { owner: 'isRecord', file: 'src/domain/unknownText.ts', bodies: [
    "typeofv==='object'&&v!==null&&!Array.isArray(v)",
    "Boolean(v)&&typeofv==='object'&&!Array.isArray(v)",
    "v!==null&&typeofv==='object'&&!Array.isArray(v)",
  ] },
  isPlainRecord: { owner: 'isRecord', file: 'src/domain/unknownText.ts', bodies: [
    "Boolean(v)&&typeofv==='object'&&!Array.isArray(v)",
    "Boolean(v&&typeofv==='object'&&!Array.isArray(v))",
  ] },
  isStringArray: { owner: 'isStringArray', file: 'src/domain/unknownText.ts', bodies: [
    "Array.isArray(v)&&v.every((item)=>typeofitem==='string')",
    "Array.isArray(v)&&v.every((v)=>typeofv==='string')",
  ] },
  isFiniteNumber: { owner: 'isFiniteNumber', file: 'src/domain/unknownText.ts', bodies: ["typeofv==='number'&&Number.isFinite(v)"] },
  finiteNumber: { owner: 'isFiniteNumber', file: 'src/domain/unknownText.ts', bodies: ["typeofv==='number'&&Number.isFinite(v)"] },
  errnoCode: { owner: 'errnoCode', file: 'src/domain/errors.ts', bodies: [
    '(vas{code?:string}|null)?.code',
    '(vasNodeJS.ErrnoException|null)?.code',
  ] },
  isAbortError: { owner: 'isAbortError', file: 'src/domain/errors.ts', bodies: [
    "Boolean(signal?.aborted)||(vinstanceofError&&(v.name==='AbortError'||(vas{code?:string}).code==='ABORT_ERR'))",
  ] },
  stringValue: { owner: 'stringValue', file: 'src/domain/unknownText.ts', bodies: ["typeofv==='string'?v:''"] },
  uniqueSorted: { owner: 'uniqueSorted', file: 'src/domain/uniqueSorted.ts', bodies: ['[...newSet(v)].sort()'] },
}

function sourceFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') out.push(...sourceFiles(rel))
    } else if (/\.tsx?$/.test(entry.name) && !/\.d\.ts$|\.generated\./.test(entry.name)) {
      out.push(rel)
    }
  }
  return out
}

/** The one returned expression of a guard, its parameter renamed `v` and spaces dropped. */
function bodyKey(fn) {
  const param = fn.parameters[0]?.name.getText()
  let expr
  if (ts.isBlock(fn.body)) {
    const [only] = fn.body.statements
    if (fn.body.statements.length !== 1 || !ts.isReturnStatement(only) || !only.expression) return null
    expr = only.expression.getText()
  } else {
    expr = fn.body.getText()
  }
  if (!param) return null
  return expr.replace(new RegExp(`\\b${param}\\b`, 'g'), 'v').replace(/\s+/g, '')
}

/** Top-level `function name` or `const name = (...) => ...` declarations. */
function topLevelDeclarations(source) {
  const found = []
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      found.push({ name: statement.name.text, node: statement, fn: statement })
    } else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
      const [decl] = statement.declarationList.declarations
      if (ts.isIdentifier(decl.name) && decl.initializer && ts.isArrowFunction(decl.initializer)) {
        found.push({ name: decl.name.text, node: statement, fn: decl.initializer })
      }
    }
  }
  return found
}

function isExported(node) {
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
}

function moduleSpecifierFor(fromRel, ownerRel) {
  let spec = path.posix.relative(path.posix.dirname(fromRel), ownerRel).replace(/\.tsx?$/, '')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

function resolvesTo(fromRel, spec, targetRel) {
  if (!spec.startsWith('.')) return false
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec)).replace(/\.tsx?$/, '')
  return resolved === targetRel.replace(/\.tsx?$/, '')
}

/** Edits as [start, end, text], applied back to front. */
function applyEdits(text, edits) {
  let out = text
  for (const [start, end, insert] of [...edits].sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + insert + out.slice(end)
  return out.replace(/\n{3,}/g, '\n\n')
}

/** Adds `names` to an import from `ownerRel`, or one new import line after the last one. */
function importEdit(source, rel, names, ownerRel) {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    if (!resolvesTo(rel, statement.moduleSpecifier.text, ownerRel)) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings) || statement.importClause.isTypeOnly) continue
    const missing = names.filter((name) => !bindings.elements.some((element) => element.name.text === name))
    if (!missing.length) return null
    const last = bindings.elements[bindings.elements.length - 1]
    return [last.getEnd(), last.getEnd(), missing.map((name) => `, ${name}`).join('')]
  }
  const imports = source.statements.filter((statement) => ts.isImportDeclaration(statement))
  const at = imports.length ? imports[imports.length - 1].getEnd() : 0
  return [at, at, `${imports.length ? '\n' : ''}import { ${names.join(', ')} } from '${moduleSpecifierFor(rel, ownerRel)}'${imports.length ? '' : '\n'}`]
}

/** Whether `name` is read anywhere but inside `declaration`. */
function usedOutside(source, name, declaration) {
  let used = false
  const visit = (node) => {
    if (used || node === declaration) return
    if (ts.isIdentifier(node) && node.text === name) used = true
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return used
}

/** Renames every identifier `from` (not a property name) to `to`. */
function renameEdits(source, from, to) {
  const edits = []
  const visit = (node) => {
    if (ts.isIdentifier(node) && node.text === from) {
      const parent = node.parent
      const isProperty = (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node)
      if (!isProperty) edits.push([node.getStart(), node.getEnd(), to])
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return edits
}

const files = ['src', 'electron', 'shared'].flatMap(sourceFiles)
const ownerFiles = new Set(Object.values(guards).map((guard) => guard.file))
const changes = new Map()
const exportedMoves = []
const undecided = []

for (const rel of files) {
  if (ownerFiles.has(rel)) continue
  const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const edits = []
  const notes = []
  /** owner file -> the names this file still uses once its copies are gone */
  const imports = new Map()
  for (const { name, node, fn } of topLevelDeclarations(source)) {
    const guard = Object.hasOwn(guards, name) ? guards[name] : undefined
    if (!guard) continue
    const key = bodyKey(fn)
    if (!key || !guard.bodies.includes(key)) {
      undecided.push(`${rel}: ${name} body ${key ?? '(not one return)'}`)
      continue
    }
    edits.push([node.getStart(source, true), node.getEnd() + (text[node.getEnd()] === '\n' ? 1 : 0), ''])
    if (name !== guard.owner) edits.push(...renameEdits(source, name, guard.owner).filter(([start]) => start < node.getStart() || start > node.getEnd()))
    if (usedOutside(source, name, node)) imports.set(guard.file, new Set([...(imports.get(guard.file) ?? []), guard.owner]))
    if (isExported(node)) exportedMoves.push({ rel, name, guard })
    notes.push(`${name} -> ${guard.owner} (${guard.file})`)
  }
  for (const [ownerRel, names] of imports) {
    const add = importEdit(source, rel, [...names], ownerRel)
    if (add) edits.push(add)
  }
  if (edits.length) changes.set(rel, { text: applyEdits(text, edits), notes })
}

// An exported copy: its importers take the name from the owner instead.
for (const { rel: copyRel, name, guard } of exportedMoves) {
  for (const rel of files) {
    const text = changes.get(rel)?.text ?? fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
    const edits = []
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      if (!resolvesTo(rel, statement.moduleSpecifier.text, copyRel)) continue
      const bindings = statement.importClause?.namedBindings
      if (!bindings || !ts.isNamedImports(bindings)) continue
      const element = bindings.elements.find((entry) => entry.name.text === name)
      if (!element) continue
      if (bindings.elements.length === 1 && !statement.importClause.name) {
        edits.push([statement.getStart(), statement.getEnd() + 1, ''])
      } else {
        const index = bindings.elements.indexOf(element)
        const start = index === 0 ? element.getStart() : bindings.elements[index - 1].getEnd()
        const end = index === 0 ? bindings.elements[1].getStart() : element.getEnd()
        edits.push([start, end, ''])
      }
      const add = importEdit(source, rel, [guard.owner], guard.file)
      if (add) edits.push(add)
    }
    if (!edits.length) continue
    const entry = changes.get(rel) ?? { notes: [] }
    entry.text = applyEdits(text, edits)
    entry.notes.push(`import ${name} from ${guard.file}`)
    changes.set(rel, entry)
  }
}

for (const [rel, { text, notes }] of changes) {
  console.log(`${rel}: ${notes.join('; ')}`)
  if (write) fs.writeFileSync(path.join(repoRoot, rel), text)
}
for (const line of undecided) console.log(`UNDECIDED ${line}`)
console.log(`${changes.size} files ${write ? 'written' : 'would change (dry run; --write applies)'}`)
