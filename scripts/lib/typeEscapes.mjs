/**
 * W10b and CH12 type-soundness counts of one source file, read from its syntax tree:
 * - `prod-explicit-any`: an `any` type written in the code (an eslint-disable comment does not hide it);
 * - `double-cast`: `x as unknown as T` (or `as any as T`), a cast through the top type;
 * - `non-null-assert`: a `value!` non-null assertion;
 * - `preload-invoke-cast`: `invoke(...) as T` (awaited or not), an IPC result cast instead of typed by its channel.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { scriptKindFor } from './voidCalls.mjs'

/** @typedef {'prod-explicit-any' | 'double-cast' | 'non-null-assert' | 'preload-invoke-cast'} TypeEscapeName */

export const typeEscapeNames = /** @type {const} */ (['prod-explicit-any', 'double-cast', 'non-null-assert', 'preload-invoke-cast'])

/** @param {ts.Node} node */
function skipParens(node) {
  let current = node
  while (ts.isParenthesizedExpression(current)) current = current.expression
  return current
}

/** @param {ts.Node} node */
function isCast(node) {
  return ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
}

/** @param {ts.Node} node */
function isTopTypeCast(node) {
  return isCast(node) && (node.type.kind === ts.SyntaxKind.UnknownKeyword || node.type.kind === ts.SyntaxKind.AnyKeyword)
}

/** @param {ts.Node} node */
function isInvokeCall(node) {
  let current = skipParens(node)
  if (ts.isAwaitExpression(current)) current = skipParens(current.expression)
  if (!ts.isCallExpression(current)) return false
  const callee = current.expression
  if (ts.isIdentifier(callee)) return callee.text === 'invoke'
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'invoke'
}

/**
 * @param {string} source
 * @param {string} rel
 * @returns {Record<TypeEscapeName, number>}
 */
export function typeEscapeCounts(source, rel) {
  const counts = /** @type {Record<TypeEscapeName, number>} */ (Object.fromEntries(typeEscapeNames.map((name) => [name, 0])))
  const kind = scriptKindFor(rel)
  if (kind !== ts.ScriptKind.TS && kind !== ts.ScriptKind.TSX) return counts
  const file = parsedSource(rel, source, kind)
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) counts['prod-explicit-any'] += 1
    else if (ts.isNonNullExpression(node)) counts['non-null-assert'] += 1
    else if (isCast(node)) {
      if (isTopTypeCast(skipParens(node.expression))) counts['double-cast'] += 1
      if (isInvokeCall(node.expression)) counts['preload-invoke-cast'] += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return counts
}
