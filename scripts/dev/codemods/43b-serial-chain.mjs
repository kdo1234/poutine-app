#!/usr/bin/env node
/**
 * Item 43b / R4c (N4): a hand-written serial queue moves onto src/domain/keyedSerial.ts.
 *
 * The copy it recognises is what item 45's codemod left of `tail.then(step, step)`:
 *
 *   const result = (async () => { try { await TAIL } catch { } return step() })()
 *   TAIL = (async () => { try { await result } catch { ... } })()   // or result.catch(() => undefined)
 *   return result
 *
 * plus the Map form (`await (MAP.get(key) ?? Promise.resolve())` ... `MAP.set(key, result.catch(...))`)
 * and the class form (`this.T = (async () => { ... await this.T ... })(); return this.T`).
 * The queue becomes `serialChain()` (`serialByKey()` for a Map), the step `TAIL.run(step)`, a
 * non-empty tail catch the chain's `onFailure`, and every other read of TAIL `TAIL.settled()`.
 * The order is the same: a step starts after the one before it settled, and a rejected step
 * still lets the next one run. Anything else is listed and left alone.
 *
 *   node scripts/dev/codemods/43b-serial-chain.mjs [--write] [--all] [<file>...]
 *
 * Without files it edits the eight copies item 45 listed; --all only reports every other match.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const args = process.argv.slice(2)
const write = args.includes('--write')
const ownerRel = 'src/domain/keyedSerial.ts'
const listed = [
  'electron/macShareQueue.ts',
  'electron/vaultWriteQueue.ts',
  'electron/runMcpServerCredentials.ts',
  'src/services/engines/loadedModelGuard.ts',
  'src/services/vaultWriteCoordinator.ts',
  'src/app/mountedVaultRuntimeBoot.ts',
]
const named = args.filter((arg) => !arg.startsWith('--'))

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(rel))
    else if (/\.tsx?$/.test(entry.name) && !/(?:\.test\.|\.d\.ts$)/.test(entry.name)) out.push(rel)
  }
  return out
}

const unwrap = (node) => (node && ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node)
const emptyCatch = (clause) => clause && clause.block.statements.length === 0

/** `(async () => { try { await X } catch {} return step() })()`: { awaited, step }. */
function settleThenStep(expr) {
  const call = unwrap(expr)
  if (!call || !ts.isCallExpression(call) || call.arguments.length) return null
  const fn = unwrap(call.expression)
  if (!fn || !ts.isArrowFunction(fn) || !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || !ts.isBlock(fn.body)) return null
  const [attempt, ret] = fn.body.statements
  if (fn.body.statements.length !== 2 || !ts.isTryStatement(attempt) || attempt.finallyBlock || !emptyCatch(attempt.catchClause)) return null
  const [only] = attempt.tryBlock.statements
  if (attempt.tryBlock.statements.length !== 1 || !ts.isExpressionStatement(only) || !ts.isAwaitExpression(only.expression)) return null
  if (!ts.isReturnStatement(ret) || !ret.expression || !ts.isCallExpression(ret.expression) || ret.expression.arguments.length) return null
  return { awaited: unwrap(only.expression.expression), step: ret.expression.expression }
}

/** The tail update after `const R = ...`: TAIL text, failure body, and the Map key. */
function tailUpdate(statement, resultName) {
  if (!statement || !ts.isExpressionStatement(statement)) return null
  const expr = statement.expression
  const settling = (value) => {
    const inner = unwrap(value)
    // R.catch(() => undefined)
    if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && inner.expression.name.text === 'catch'
      && inner.expression.expression.getText() === resultName) return { failure: [] }
    // (async () => { try { await R } catch { ... } })()
    if (ts.isCallExpression(inner) && !inner.arguments.length) {
      const fn = unwrap(inner.expression)
      if (fn && ts.isArrowFunction(fn) && ts.isBlock(fn.body) && fn.body.statements.length === 1 && ts.isTryStatement(fn.body.statements[0])) {
        const attempt = fn.body.statements[0]
        const [only] = attempt.tryBlock.statements
        if (only && ts.isExpressionStatement(only) && ts.isAwaitExpression(only.expression) && only.expression.expression.getText() === resultName && attempt.catchClause) {
          const failure = attempt.catchClause.block.statements.filter((s) => !(ts.isReturnStatement(s) && !s.expression))
          return { failure }
        }
      }
    }
    return null
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const found = settling(expr.right)
    return found && { tail: expr.left.getText(), ...found }
  }
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === 'set' && expr.arguments.length === 2) {
    const found = settling(expr.arguments[1])
    return found && { tail: expr.expression.expression.getText(), key: expr.arguments[0].getText(), ...found }
  }
  return null
}

function findCopies(source) {
  const copies = []
  const visit = (node) => {
    if (ts.isBlock(node)) {
      const statements = node.statements
      statements.forEach((statement, index) => {
        if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1) {
          const [decl] = statement.declarationList.declarations
          const found = decl.initializer && settleThenStep(decl.initializer)
          if (!found || !ts.isIdentifier(decl.name)) return
          const update = tailUpdate(statements[index + 1], decl.name.text)
          if (!update) return
          const keyed = Boolean(update.key)
          const awaited = found.awaited.getText()
          const expected = keyed ? `${update.tail}.get(${update.key}) ?? Promise.resolve()` : update.tail
          if (awaited !== expected) return
          const after = statements[index + 2]
          const returnsResult = after && ts.isReturnStatement(after) && after.expression?.getText() === decl.name.text
          copies.push({ start: statement, end: returnsResult ? after : statements[index + 1], tail: update.tail, key: update.key, step: found.step.getText(), failure: update.failure, result: decl.name.text, returnsResult })
        } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) && statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const found = settleThenStep(statement.expression.right)
          const tail = statement.expression.left.getText()
          if (!found || found.awaited.getText() !== tail) return
          const after = statements[index + 1]
          const returnsTail = after && ts.isReturnStatement(after) && after.expression?.getText() === tail
          copies.push({ start: statement, end: returnsTail ? after : statement, tail, step: found.step.getText(), failure: [], returnsResult: returnsTail })
        }
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return copies
}

/** The `let T = Promise.resolve()`, `const T = new Map()` or class property declaring the tail. */
function tailDeclaration(source, tail) {
  const name = tail.replace(/^this\./, '')
  let found = null
  const visit = (node) => {
    if (found) return
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && !tail.startsWith('this.')) found = node
    else if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && tail.startsWith('this.')) found = node
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function moduleSpecifier(rel, usesTsExtension) {
  let spec = path.posix.relative(path.posix.dirname(rel), ownerRel)
  if (!usesTsExtension) spec = spec.replace(/\.ts$/, '')
  return spec.startsWith('.') ? spec : `./${spec}`
}

function rewrite(rel, text) {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const copies = findCopies(source)
  if (!copies.length) return null
  const edits = []
  const owners = new Set()
  const notes = []
  for (const copy of copies) {
    const decl = tailDeclaration(source, copy.tail)
    if (!decl) {
      notes.push(`UNDECIDED ${copy.tail}: no declaration`)
      continue
    }
    const keyed = Boolean(copy.key)
    const factory = keyed ? 'serialByKey' : 'serialChain'
    owners.add(factory)
    const indent = text.slice(text.lastIndexOf('\n', copy.start.getStart()) + 1, copy.start.getStart())
    const failure = copy.failure.map((s) => s.getText()).join('; ')
    const call = keyed ? `${copy.tail}.run(${copy.key}, ${copy.step})` : `${copy.tail}.run(${copy.step})`
    const replacement = copy.returnsResult ? `return ${call}` : `const ${copy.result} = ${call}`
    edits.push([copy.start.getStart(), copy.end.getEnd(), replacement])
    const options = failure ? `{ onFailure: () => { ${failure} } }` : ''
    if (ts.isPropertyDeclaration(decl)) {
      const modifiers = (decl.modifiers ?? []).map((m) => m.getText()).filter((m) => m !== 'readonly')
      edits.push([decl.getStart(), decl.getEnd(), `${[...modifiers, 'readonly'].join(' ')} ${decl.name.getText()} = ${factory}(${options})`])
    } else {
      const list = decl.parent
      const keyword = (list.flags & ts.NodeFlags.Const) !== 0 ? 'const' : 'let'
      edits.push([list.getStart(), list.getEnd(), `const ${decl.name.getText()} = ${factory}(${options})`])
      if (keyword === 'let') notes.push(`${copy.tail}: let -> const`)
    }
    // Every other read of the tail waits for the chain to settle.
    const covered = [[copy.start.getStart(), copy.end.getEnd()], [decl.getStart(), decl.getEnd()]]
    const visit = (node) => {
      const inside = covered.some(([start, end]) => node.getStart() >= start && node.getEnd() <= end)
      if (inside) return
      if (node.getText() === copy.tail && (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const parent = node.parent
        const settledCatch = ts.isPropertyAccessExpression(parent) && parent.name.text === 'catch' && ts.isCallExpression(parent.parent)
        const target = settledCatch ? parent.parent : node
        edits.push([target.getStart(), target.getEnd(), keyed ? `${copy.tail}.drain()` : `${copy.tail}.settled()`])
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    notes.push(`${copy.tail} -> ${factory}${failure ? ' (onFailure)' : ''}`)
  }
  if (!owners.size) return { text, notes }
  const usesTs = /from '\.[^']*\.ts'/.test(text)
  const imports = source.statements.filter((s) => ts.isImportDeclaration(s))
  const at = imports.length ? imports[imports.length - 1].getEnd() : 0
  edits.push([at, at, `${imports.length ? '\n' : ''}import { ${[...owners].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from '${moduleSpecifier(rel, usesTs)}'${imports.length ? '' : '\n'}`])
  let out = text
  for (const [start, end, insert] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + insert + out.slice(end)
  return { text: out, notes }
}

const all = args.includes('--all')
const files = named.length ? named : all ? ['src', 'electron', 'shared'].flatMap(walk) : listed
for (const rel of files) {
  if (rel === ownerRel) continue
  const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
  const result = rewrite(rel, text)
  if (!result) continue
  console.log(`${rel}: ${result.notes.join('; ')}`)
  if (write && !all) fs.writeFileSync(path.join(repoRoot, rel), result.text)
}
