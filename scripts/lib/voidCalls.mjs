/**
 * CH14 `void-calls`: a `void` operator applied to a call (`void f()`, `void p.then(...)`).
 * A size pin, not a ban. A type `void`, `void unused`, and `void 0` are not calls.
 * `.then` is not this count. A lazy `import()` is the only `.then` CH14 keeps.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { unwrapExpression } from './unwrapExpression.mjs'

/**
 * The script kind of a TypeScript or JavaScript source by its extension, or null for any other file.
 * @param {string} rel
 * @returns {ts.ScriptKind | null}
 */
export function scriptKindFor(rel) {
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (rel.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (rel.endsWith('.ts')) return ts.ScriptKind.TS
  if (rel.endsWith('.mjs') || rel.endsWith('.js') || rel.endsWith('.cjs')) return ts.ScriptKind.JS
  return null
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function voidCallCount(source, rel) {
  const kind = scriptKindFor(rel)
  if (!kind || !/\bvoid\b/u.test(source)) return 0
  const file = parsedSource(rel, source, kind)
  let count = 0
  const visit = (node) => {
    if (ts.isVoidExpression(node) && ts.isCallExpression(unwrapExpression(node.expression, { nonNull: true, await: true }))) count += 1
    ts.forEachChild(node, visit)
  }
  visit(file)
  return count
}
