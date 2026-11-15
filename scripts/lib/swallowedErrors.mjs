/**
 * CH11 / OB14: where an error is swallowed. Swallowing is allowed only for best-effort work (preloads,
 * local UI preferences, cleanup), and such a site says so with `// best-effort: <reason>`; any other site
 * logs through the logger or surfaces the error (docs/technical-guide.md, UI-4).
 *
 * - `empty-catch`: a catch whose block holds no statement. A comment does not make it less empty.
 * - `catch-default-return`: a catch that only answers a default (after at most assignments and declarations) (`return null`, `return []`, `return fallback`,
 *   `continue`, ...) and never reads the error.
 * - `noop-promise-catch`: `.catch(() => undefined)` and every other handler that drops the error and
 *   answers nothing or a default.
 * - `swift-try-question`: a Swift `try?`.
 * - `python-except-pass`: a Python `except ...:` whose whole body is `pass`.
 *
 * The reason exempts a site on the site's own line, on the line above it, or (a catch) inside its block.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { splitLines } from './splitLines.mjs'
import { replaceTail } from './textTails.mjs'
import { unwrapExpression } from './unwrapExpression.mjs'
import { scriptKindFor } from './voidCalls.mjs'

const bestEffortReason = /\/[/*]\s*best-effort:\s*\S/u

/**
 * A value that says nothing about the failure: a keyword, a literal, an empty collection, or a fallback held in a
 * name. A closed failure such as `{ ok: false, reason: 'x' }` tells the caller, so it does not count.
 * @param {ts.Expression} node
 * @param {string | undefined} errorName the handler's name for the error: answering it hands the error on
 */
function isDefaultAnswer(node, errorName) {
  const value = unwrapExpression(node, {})
  if (ts.isVoidExpression(value)) return isDefaultAnswer(value.expression, errorName)
  if (ts.isPrefixUnaryExpression(value)) return isDefaultAnswer(value.operand, errorName)
  if (ts.isIdentifier(value)) return value.text !== errorName
  if (ts.isNewExpression(value)) return (value.arguments?.length ?? 0) === 0
  if (ts.isArrayLiteralExpression(value)) return value.elements.length === 0
  if (ts.isObjectLiteralExpression(value)) return value.properties.length === 0
  return (
    value.kind === ts.SyntaxKind.NullKeyword
    || value.kind === ts.SyntaxKind.TrueKeyword
    || value.kind === ts.SyntaxKind.FalseKeyword
    || ts.isNumericLiteral(value)
    || ts.isStringLiteralLike(value)
  )
}

/** @param {ts.Node} node whether the subtree calls, throws, awaits or assigns a property: a way to log, surface or record the failure */
function actsOnAnything(node) {
  let acts = false
  const visit = (child) => {
    if (ts.isCallExpression(child) || ts.isNewExpression(child) || ts.isThrowStatement(child) || ts.isAwaitExpression(child) || ts.isTaggedTemplateExpression(child) || (ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.EqualsToken && !ts.isIdentifier(child.left))) acts = true
    else ts.forEachChild(child, visit)
  }
  visit(node)
  return acts
}

/** @param {ts.Node} node @param {string} name whether the subtree reads the identifier `name` */
function readsName(node, name) {
  let reads = false
  const visit = (child) => {
    if (ts.isIdentifier(child) && child.text === name) reads = true
    else ts.forEachChild(child, visit)
  }
  visit(node)
  return reads
}

/**
 * A catch that answers a default as its last statement and never reads the error. With several statements the
 * earlier ones may only declare or assign a local: a call, throw, await or property write there could log, surface or record the failure.
 * @param {ts.CatchClause} clause
 */
function answersOnlyADefault(clause) {
  const statements = clause.block.statements
  const last = statements[statements.length - 1]
  if (!last) return false
  const name = clause.variableDeclaration && ts.isIdentifier(clause.variableDeclaration.name) ? clause.variableDeclaration.name.text : undefined
  if (statements.length > 1 && (statements.slice(0, -1).some((statement) => actsOnAnything(statement) || (name !== undefined && readsName(statement, name))))) return false
  if (ts.isContinueStatement(last) || ts.isBreakStatement(last)) return true
  if (!ts.isReturnStatement(last)) return false
  return !last.expression || isDefaultAnswer(last.expression, name)
}

/** A handler that drops the error and answers nothing or a default. @param {ts.Expression | undefined} handler */
function isNoopHandler(handler) {
  if (!handler) return false
  const fn = unwrapExpression(handler, {})
  if (ts.isIdentifier(fn)) return /^(?:noop|ignore\w*)$/iu.test(fn.text)
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false
  const [param] = fn.parameters
  const name = param && ts.isIdentifier(param.name) ? param.name.text : undefined
  if (!ts.isBlock(fn.body)) return isDefaultAnswer(fn.body, name)
  const [only, ...rest] = fn.body.statements
  if (!only) return true
  if (rest.length > 0 || !ts.isReturnStatement(only)) return false
  return !only.expression || isDefaultAnswer(only.expression, name)
}

/**
 * @param {string} source
 * @param {string} rel
 * @returns {{ emptyCatch: number[], catchDefaultReturn: number[], noopPromiseCatch: number[] }} the 1-based lines of each site
 */
export function swallowedErrorLines(source, rel = 'src/a.ts') {
  const sites = { emptyCatch: [], catchDefaultReturn: [], noopPromiseCatch: [] }
  const kind = scriptKindFor(rel)
  if (kind === null || !source.includes('catch')) return sites
  const tree = parsedSource(rel, source, kind)
  const starts = tree.getLineStarts()
  const lineAt = (position) => tree.getLineAndCharacterOfPosition(position).line
  const rowAt = (line) => (line < 0 ? '' : source.slice(starts[line], starts[line + 1] ?? source.length))
  const reasonOnOrAbove = (line) => bestEffortReason.test(rowAt(line)) || bestEffortReason.test(rowAt(line - 1))
  const visit = (node) => {
    if (ts.isCatchClause(node)) {
      const line = lineAt(node.getStart(tree))
      const empty = node.block.statements.length === 0
      if ((empty || answersOnlyADefault(node)) && !reasonOnOrAbove(line) && !bestEffortReason.test(source.slice(node.block.getStart(tree), node.block.getEnd()))) {
        (empty ? sites.emptyCatch : sites.catchDefaultReturn).push(line + 1)
      }
    } else if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'catch'
      && isNoopHandler(node.arguments[0])
    ) {
      const line = lineAt(node.expression.name.getStart(tree))
      if (!reasonOnOrAbove(line)) sites.noopPromiseCatch.push(line + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return sites
}

const swiftCommentOrString = /"""[\s\S]*?"""|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/gu

/**
 * The line of each `try?` in Swift code, not in a comment or a string.
 * @param {string} source
 * @returns {number[]}
 */
export function swiftTryQuestionLines(source) {
  if (!source.includes('try?')) return []
  const code = source.replace(swiftCommentOrString, (skipped) => skipped.replace(/[^\n]/gu, ' '))
  const rowAround = (index) => source.slice(source.lastIndexOf('\n', index - 1) + 1, source.indexOf('\n', index) === -1 ? source.length : source.indexOf('\n', index))
  const lines = []
  let line = 1
  let counted = 0
  for (const { index } of code.matchAll(/\btry\?/gu)) {
    for (let next = code.indexOf('\n', counted); next !== -1 && next < index; next = code.indexOf('\n', counted)) {
      line += 1
      counted = next + 1
    }
    const rowStart = source.lastIndexOf('\n', index - 1) + 1
    const reasoned = bestEffortReason.test(rowAround(index)) || (rowStart > 0 && bestEffortReason.test(rowAround(rowStart - 1)))
    if (!reasoned) lines.push(line)
  }
  return lines
}

/**
 * `/^(\s*)except\b[^#]*?:(.*)$/u.exec(row)` as `{ indent, body }` without its backtracking: the row's
 * indentation, and what follows the clause's colon when no `#` comes before that colon.
 */
export function exceptHeader(row) {
  const rest = row.trimStart()
  if (!/^except\b/u.test(rest)) return null
  // `.` stops at a line break, so the colon is the first one after the row's last break.
  const lastBreak = Math.max(...['\n', '\r', '\u2028', '\u2029'].map((breaker) => rest.lastIndexOf(breaker)))
  const colon = rest.indexOf(':', lastBreak + 1)
  const hash = rest.indexOf('#')
  if (colon < 0 || (hash >= 0 && hash < colon)) return null
  return { indent: row.slice(0, row.length - rest.length), body: rest.slice(colon + 1) }
}

/**
 * The line of each Python `except ...:` whose whole body is `pass`, on the same line or alone on the next code
 * line. A `# best-effort: <reason>` on the except line, the line above it or the `pass` row exempts it. A comment
 * or a docstring line between is skipped; a string or comment that merely contains the words is not a site.
 * @param {string} source
 * @returns {number[]}
 */
export function pythonExceptPassLines(source) {
  if (!source.includes('except')) return []
  const rows = splitLines(source)
  const lines = []
  rows.forEach((row, index) => {
    const found = exceptHeader(row)
    if (!found) return
    const inlineBody = replaceTail(found.body, /#/u).trim()
    let passRow = index
    if (inlineBody === '') {
      passRow = index + 1
      while (passRow < rows.length && (rows[passRow].trim() === '' || rows[passRow].trim().startsWith('#'))) passRow += 1
      const body = passRow < rows.length ? replaceTail(rows[passRow], /#/u).trim() : undefined
      const after = rows.slice(passRow + 1).find((next) => next.trim() !== '' && !next.trim().startsWith('#'))
      const indentOf = (text) => /^\s*/u.exec(text)[0].length
      if (body !== 'pass' || (after !== undefined && indentOf(after) > found.indent.length)) return
    } else if (inlineBody !== 'pass') return
    const exempt = [row, rows[index - 1] ?? '', rows[passRow]].some((text) => bestEffortReason.test(text.replace(/^(\s*)#/u, '$1//')) || /#\s*best-effort:\s*\S/u.test(text))
    if (!exempt) lines.push(index + 1)
  })
  return lines
}
