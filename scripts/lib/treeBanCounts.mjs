/**
 * The syntax-tree counts of one production file, run back to back so parsedSource.mjs parses it once
 * (TEST-WAITS). They live apart from the RAT-1 test so the tree-count cache salts on these counters
 * and what they import, not on every module of scripts/lib or on the whole test file.
 */
import ts from 'typescript'
import { untaggedDirectionalIcons } from './directionalIcons.mjs'
import { jsonParseCastCount } from './jsonParseCasts.mjs'
import { parsedSource } from './parsedSource.mjs'
import { setTimeoutZeroCount } from './setTimeoutZero.mjs'
import { swallowedErrorLines } from './swallowedErrors.mjs'
import { thenOutsideLazyImportCount } from './thenCalls.mjs'
import { typeEscapeCounts } from './typeEscapes.mjs'
import { unownedUiPromiseThens } from './uiPromiseOwned.mjs'
import { voidCalleeUnownedCount } from './voidCalleeUnowned.mjs'
import { voidCallCount } from './voidCalls.mjs'

/**
 * Y15/SG5 (`unlabelled-icon-buttons`): raw `<button>` elements whose only children are icons
 * (lucide imports, `*Icon` components, `<svg>`, spans of icons) and that carry no aria-label,
 * aria-labelledby or title and no spread props. The AST method of the sweep's measure.
 * @param {string} rel
 * @param {string} text
 * @returns {string[]}
 */
export function unlabelledIconButtons(rel, text) {
  const source = parsedSource(rel, text, ts.ScriptKind.TSX)
  const icons = new Set()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !/lucide|icons?/iu.test(statement.moduleSpecifier.text)) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) icons.add(element.name.text)
  }
  const isIcon = (name) => icons.has(name) || /Icon$/u.test(name) || name === 'svg'
  const onlyIcons = (children) => children.every((child) => {
    if (ts.isJsxText(child)) return child.text.trim() === ''
    if (ts.isJsxExpression(child)) return !child.expression || (ts.isJsxSelfClosingElement(child.expression) && isIcon(child.expression.tagName.getText(source)))
    if (ts.isJsxSelfClosingElement(child)) return isIcon(child.tagName.getText(source))
    if (ts.isJsxElement(child)) {
      const name = child.openingElement.tagName.getText(source)
      if (isIcon(name)) return true
      const srOnly = child.openingElement.attributes.properties.some((attribute) => ts.isJsxAttribute(attribute) && /sr-only|visually-hidden/u.test(attribute.initializer?.getText(source) ?? ''))
      return name === 'span' && !srOnly && onlyIcons(child.children)
    }
    return false
  })
  const sites = []
  const visit = (node) => {
    const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null
    if (opening && opening.tagName.getText(source) === 'button') {
      const props = opening.attributes.properties
      const labelled = props.some((attribute) => ts.isJsxSpreadAttribute(attribute) || (ts.isJsxAttribute(attribute) && ['aria-label', 'aria-labelledby', 'title'].includes(attribute.name.getText(source))))
      if (!labelled && onlyIcons(ts.isJsxElement(node) ? node.children : ts.factory.createNodeArray())) sites.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}

/**
 * @param {string} rel
 * @param {string} text
 */
export function treeCounts(rel, text) {
  const tsx = rel.endsWith('.tsx')
  // D-SE5: the UI's void .then chains (ui-promise-owned).
  const ui = /^(?:src\/components|src\/app|src\/learn)\//u.test(rel) && /\.tsx?$/u.test(rel)
  const swallowed = swallowedErrorLines(text, rel)
  return {
    typeEscapes: typeEscapeCounts(text, rel),
    uiPromiseOwned: ui ? unownedUiPromiseThens(text, tsx ? 'tsx' : 'ts') : 0,
    setTimeoutZero: setTimeoutZeroCount(text, rel),
    jsonParseCast: jsonParseCastCount(text, rel),
    thenOutsideLazyImport: thenOutsideLazyImportCount(text, rel),
    voidCalls: voidCallCount(text, rel),
    // CH14: a same-file void callee that returns a promise and does not catch (void-callee-unowned).
    voidCalleeUnowned: voidCalleeUnownedCount(text, rel),
    emptyCatch: swallowed.emptyCatch.length,
    catchDefaultReturn: swallowed.catchDefaultReturn.length,
    noopPromiseCatch: swallowed.noopPromiseCatch.length,
    unlabelledIconButtons: tsx ? unlabelledIconButtons(rel, text).length : 0,
    untaggedDirectionalIcons: tsx ? untaggedDirectionalIcons(rel, text).length : 0,
  }
}
