/**
 * CH21 `json-parse-cast`: a `JSON.parse(...) as T` in production TypeScript under src/ and
 * electron/ where T is not `unknown`. A parsed body is untrusted; it goes through
 * `decodeJson` (src/domain/jsonDecode.ts) with a guard, never through a cast.
 * `as unknown` and a bare `JSON.parse` that feeds a guard stay.
 */
import ts from 'typescript'
import { parsedSource } from './parsedSource.mjs'
import { isThenScopeSource } from './thenCalls.mjs'

/** @param {string} rel */
export function isJsonParseScopeSource(rel) {
  return isThenScopeSource(rel)
}

/**
 * The `JSON.parse(...)` calls cast to a type other than `unknown`.
 * @param {string} source
 * @param {string} rel
 * @returns {{ call: ts.CallExpression, cast: ts.AsExpression, file: ts.SourceFile }[]}
 */
export function jsonParseCastSites(source, rel) {
  if (!isJsonParseScopeSource(rel) || !source.includes('JSON')) return []
  const file = parsedSource(rel, source, rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sites = []
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(file) === 'JSON' &&
      node.expression.name.text === 'parse'
    ) {
      let parent = node.parent
      while (ts.isParenthesizedExpression(parent)) parent = parent.parent
      if (ts.isAsExpression(parent) && parent.type.kind !== ts.SyntaxKind.UnknownKeyword) sites.push({ call: node, cast: parent, file })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return sites
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function jsonParseCastCount(source, rel) {
  return jsonParseCastSites(source, rel).length
}
