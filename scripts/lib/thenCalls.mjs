/**
 * CH14 `then-outside-lazy-import`: a `.then(` call in production TypeScript under src/ and
 * electron/ whose chain does not start at a lazy `import()`. Async code is async/await; the
 * only `.then` CH14 keeps is `import('./m').then(...)`, where a chain of `.then`, `.catch`
 * and `.finally` links leads back to the import. An optional `x?.then(...)` counts too.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'

/** @param {string} rel */
export function isThenScopeSource(rel) {
  if (!/\.(?:ts|tsx)$/u.test(rel) || rel.endsWith('.d.ts')) return false
  if (!rel.startsWith('src/') && !rel.startsWith('electron/')) return false
  if (/\.(?:test|spec|e2e)\.[jt]sx?$/u.test(rel)) return false
  return !/(?:^|\/)(?:tests?|testFixtures|e2e|__mocks__|fixtures)\//u.test(rel)
}

const linkNames = new Set(['then', 'catch', 'finally'])

/** @param {ts.Node} node */
function unwrapParens(node) {
  let value = node
  while (ts.isParenthesizedExpression(value)) value = value.expression
  return value
}

/** @param {ts.Node} node */
function linkName(node) {
  if (!ts.isCallExpression(node)) return undefined
  const callee = unwrapParens(node.expression)
  if (!ts.isPropertyAccessExpression(callee) || !linkNames.has(callee.name.text)) return undefined
  return callee.name.text
}

/** The receiver a chain of then/catch/finally links starts at. @param {ts.CallExpression} call */
function chainBase(call) {
  let current = unwrapParens(call)
  while (linkName(current)) current = unwrapParens(/** @type {ts.PropertyAccessExpression} */ (unwrapParens(current.expression)).expression)
  return current
}

/**
 * The 1-based line of every `.then(` call outside a lazy import chain.
 * @param {string} source
 * @param {string} rel
 */
export function thenOutsideLazyImportLines(source, rel) {
  if (!isThenScopeSource(rel) || !source.includes('then')) return []
  const file = parsedSource(rel, source, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines = []
  const visit = (node) => {
    if (linkName(node) === 'then') {
      const base = chainBase(node)
      if (!(ts.isCallExpression(base) && base.expression.kind === ts.SyntaxKind.ImportKeyword)) {
        lines.push(file.getLineAndCharacterOfPosition(node.expression.name.getStart(file)).line + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return lines
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function thenOutsideLazyImportCount(source, rel) {
  return thenOutsideLazyImportLines(source, rel).length
}
