/**
 * CH14 `set-timeout-zero`: a `setTimeout` / `window.setTimeout` / `globalThis.setTimeout`
 * used to sequence work (delay omitted or the literal 0). `socket.setTimeout(500)` is a
 * different method. A real delay does not count.
 */
import path from 'node:path'
import ts from 'typescript'
import { parsedSource, unwrapExpression as unwrap } from './parsedSource.mjs'
import { scriptKindFor } from './voidCalls.mjs'
import { ensureNamedImport } from './uiPromiseOwned.mjs'

const fallbackPerformance = 'window.requestAnimationFrame ?? ((callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0))'
const fallbackDirect = 'window.requestAnimationFrame ?? ((callback: FrameRequestCallback) => window.setTimeout(callback, 0))'

/**
 * @param {string} source
 * @param {string} rel
 */
function parsed(source, rel) {
  const kind = scriptKindFor(rel)
  if (!kind) return null
  return parsedSource(rel, source, kind)
}

/**
 * @param {ts.Expression} expr
 */
function isTimerSetTimeout(expr) {
  const target = unwrap(expr)
  if (ts.isIdentifier(target)) return target.text === 'setTimeout'
  if (!ts.isPropertyAccessExpression(target) && !ts.isPropertyAccessChain(target)) return false
  if (target.name.text !== 'setTimeout') return false
  const object = unwrap(target.expression)
  return ts.isIdentifier(object) && (object.text === 'window' || object.text === 'globalThis')
}

/**
 * @param {ts.CallExpression} call
 */
export function delayIsZero(call) {
  if (call.arguments.length === 0) return false
  if (call.arguments.length === 1) return true
  const delay = unwrap(call.arguments[1])
  return ts.isNumericLiteral(delay) && Number(delay.text) === 0
}

/**
 * @param {ts.Node} node
 */
function returnValueUsed(node) {
  const parent = node.parent
  if (!parent) return false
  if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent)) {
    return returnValueUsed(parent)
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) return true
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === node) return true
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) return true
  if (ts.isReturnStatement(parent) && parent.expression === node) return true
  return false
}

/**
 * @param {string} source
 * @param {string} [rel]
 */
export function setTimeoutZeroCount(source, rel = 'src/a.ts') {
  if (!source.includes('setTimeout')) return 0
  const sf = parsed(source, rel)
  if (!sf) return 0
  let count = 0
  const visit = (node) => {
    if (ts.isCallExpression(node) && isTimerSetTimeout(node.expression) && delayIsZero(node)) count += 1
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

/**
 * UI waits a frame. Node services and scripts yield with a microtask (no `window`).
 * @param {string} rel
 */
export function scheduleMode(rel) {
  if (rel.startsWith('src/services/') || rel.startsWith('scripts/') || rel.startsWith('electron/')) return 'micro'
  return 'frame'
}

/**
 * @param {string} rel
 */
export function animationFrameSpecifier(rel) {
  const spec = path.relative(path.dirname(rel), 'src/platform/animationFrame').replaceAll('\\', '/')
  return spec.startsWith('.') ? spec : `./${spec}`
}

/**
 * @param {ts.Node} callback
 * @param {string} source
 * @param {ts.SourceFile} sf
 * @param {'frame' | 'micro'} mode
 */
function scheduledCall(callback, source, sf, mode) {
  const text = source.slice(callback.getStart(sf), callback.end)
  if (mode === 'micro') return `queueMicrotask(${text})`
  if (ts.isIdentifier(callback)) return `requestFrame(() => { ${text}() })`
  return `requestFrame(${text})`
}

/**
 * Drops the rAF-missing `setTimeout(..., 0)` fallback, then rewrites zero-delay
 * `setTimeout` calls whose id is not stored. Stored ids stay for a hand edit
 * (they share `clearTimeout` with a real delay, or must stay cancellable).
 * @param {string} source
 * @param {string} rel
 */
export function rewriteZeroDelayTimeouts(source, rel) {
  let text = source.replaceAll(
    /^[ \t]*const requestFrame = window\.requestAnimationFrame \?\? \(\(callback: FrameRequestCallback\) => window\.setTimeout\(\(\) => callback\(performance\.now\(\)\), 0\)\)\n/gmu,
    '',
  )
  text = text.replaceAll(fallbackPerformance, 'requestFrame')
  text = text.replaceAll(fallbackDirect, 'requestFrame')
  text = text.replaceAll(
    /^[ \t]*const cancelFrame = window\.cancelAnimationFrame \?\? window\.clearTimeout\n/gmu,
    '',
  )
  text = text.replaceAll('window.cancelAnimationFrame ?? window.clearTimeout', 'cancelFrame')

  const sf = parsed(text, rel)
  if (!sf) return text
  const mode = scheduleMode(rel)
  /** @type {{ start: number, end: number, text: string }[]} */
  const edits = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && isTimerSetTimeout(node.expression) && delayIsZero(node) && !returnValueUsed(node) && node.arguments[0]) {
      edits.push({
        start: node.getStart(sf),
        end: node.end,
        text: scheduledCall(node.arguments[0], text, sf, mode),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  edits.sort((a, b) => b.start - a.start)
  let next = text
  for (const edit of edits) next = `${next.slice(0, edit.start)}${edit.text}${next.slice(edit.end)}`
  // `const schedule = requestFrame` has no call paren, so a call-only check would skip the import.
  if (/\brequestFrame\b/u.test(next)) next = ensureNamedImport(next, animationFrameSpecifier(rel), 'requestFrame')
  if (/\bcancelFrame\b/u.test(next)) next = ensureNamedImport(next, animationFrameSpecifier(rel), 'cancelFrame')
  return next
}
