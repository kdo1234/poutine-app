import ts from 'typescript'

/**
 * Strips the wrappers that do not change which expression runs: parentheses, `as`, `satisfies`,
 * and, when asked for, `!`, `await` and `<T>x` assertions. The one owner of this loop for the
 * lib checks; each passes the wrapper set its rule counts through.
 * @param {ts.Node} node
 * @param {{ nonNull?: boolean, await?: boolean, typeAssertion?: boolean }} [also]
 * @returns {ts.Node}
 */
export function unwrapExpression(node, also = {}) {
  let current = node
  while (
    current
    && (ts.isParenthesizedExpression(current)
      || ts.isAsExpression(current)
      || ts.isSatisfiesExpression(current)
      || (also.nonNull && ts.isNonNullExpression(current))
      || (also.await && ts.isAwaitExpression(current))
      || (also.typeAssertion && ts.isTypeAssertionExpression(current)))
  ) current = current.expression
  return current
}
