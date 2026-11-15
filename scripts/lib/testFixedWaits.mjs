import { splitLines } from './splitLines.mjs'
/**
 * TEST-WAITS `test-fixed-waits`: a test that waits on the clock instead of on an event. Under load
 * a fixed wait is too short (the work is not done yet) and a raised timeout hides that a test is
 * slow, so these are the load-sensitive tests the strict ratchet only lets fall.
 *
 * In a TypeScript or JavaScript test file, read from the syntax tree:
 * - `await sleep(ms)`, `await delay(ms)`, `await wait(ms)`, `await pause(ms)` or an awaited
 *   timers/promises `setTimeout(ms)`, with any delay but a literal 0;
 * - `await new Promise(...)` whose executor starts a `setTimeout` with a delay other than 0
 *   (a timer with no delay or a 0 one waits for a turn of the event loop, not for time);
 * - a test, suite or hook (`it`, `test`, `describe`, `beforeAll`, ...) given a timeout above the
 *   30 s default (vitest.config.ts testTimeout), as a number or `{ timeout }`, and a
 *   `vi.setConfig` that raises testTimeout or hookTimeout.
 * Fake-timer moves (`vi.advanceTimersByTime`) wait for nothing and are not counted. An event wait
 * with a deadline (`vi.waitFor`, `expect.poll`, a wait on a line or a process exit) is the fix.
 *
 * In a Swift test file, each code line with `Thread.sleep`, `Task.sleep`, `usleep(`, a bare
 * `sleep(`, `asyncAfter(` or a clock's `.sleep(for:` / `.sleep(until:` (`ContinuousClock().sleep`,
 * `SuspendingClock().sleep`, `clock.sleep`) is one. The one exception is the body of the test
 * support function `withDeadline(seconds:)`: a watchdog bounds work that answers on its own and ends
 * when it does, so its sleep waits for nothing. Its callers hold no sleep to count.
 */
import ts from 'typescript'
import { isPlannedTest } from './plannedTest.mjs'
import { parsedSource, unwrapExpression as unwrap } from './parsedSource.mjs'
import { scriptKindFor } from './voidCalls.mjs'
import { replaceTail } from './textTails.mjs'

/** vitest.config.ts `testTimeout`. */
export const defaultTestTimeoutMs = 30_000

const sleepNames = /^(?:sleep|delay|wait|pause|setTimeout)$/u
const testCalls = new Set(['it', 'test', 'describe', 'suite', 'bench', 'beforeAll', 'beforeEach', 'afterAll', 'afterEach'])
/** Every counted wait names a timer word or holds a number of four or more digits (a raised
 *  timeout is above 30 000 ms); a file with neither is not parsed. */
const waitWords = /\b(?:sleep|delay|wait|pause)\s*\(|setTimeout|setConfig|\d[\d_]{3,}/u
const swiftWait = /\bThread\.sleep\b|\bTask\.sleep\b|\busleep\s*\(|(?<![.\w])sleep\s*\(|\basyncAfter\s*\(|\.sleep\s*\(\s*(?:for|until)\s*:/u

function calleeName(expr) {
  const target = unwrap(expr)
  if (ts.isIdentifier(target)) return target.text
  if (ts.isPropertyAccessExpression(target)) return target.name.text
  return ''
}

/** The value of a numeric literal, `3 * 60_000`-style arithmetic of them, or a same-file const naming one. */
function numericValue(node, constants) {
  const value = unwrap(node)
  if (ts.isNumericLiteral(value)) return Number(value.text)
  if (ts.isIdentifier(value)) return constants.get(value.text) ?? null
  if (ts.isBinaryExpression(value)) {
    const left = numericValue(value.left, constants)
    const right = numericValue(value.right, constants)
    if (left === null || right === null) return null
    if (value.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right
    if (value.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right
  }
  return null
}

function isZero(node, constants) {
  return node !== undefined && numericValue(node, constants) === 0
}

/** The root name of `it.each(table)(...)`, `test.concurrent.skip(...)` and the like. */
function testCallRoot(expr) {
  let current = unwrap(expr)
  for (;;) {
    if (ts.isCallExpression(current)) current = unwrap(current.expression)
    else if (ts.isPropertyAccessExpression(current)) current = unwrap(current.expression)
    else return ts.isIdentifier(current) ? current.text : ''
  }
}

function raisedTimeout(arg, constants, names = ['timeout']) {
  const value = unwrap(arg)
  if (ts.isObjectLiteralExpression(value)) {
    return value.properties.some((property) => ts.isPropertyAssignment(property)
      && names.includes(property.name.getText())
      && (numericValue(property.initializer, constants) ?? 0) > defaultTestTimeoutMs)
  }
  return (numericValue(value, constants) ?? 0) > defaultTestTimeoutMs
}

/** Whether a `new Promise(executor)` starts a timer with a real delay. */
function promiseWithTimer(node, constants) {
  let found = false
  const visit = (child) => {
    if (found) return
    if (ts.isCallExpression(child) && calleeName(child.expression) === 'setTimeout' && child.arguments.length >= 2 && !isZero(child.arguments[1], constants)) found = true
    else ts.forEachChild(child, visit)
  }
  for (const arg of node.arguments ?? []) visit(arg)
  return found
}

function scriptSites(source, rel) {
  const kind = scriptKindFor(rel)
  if (!kind || !waitWords.test(source)) return []
  const file = parsedSource(rel, source, kind)
  const constants = new Map()
  const sites = []
  const add = (node, kind) => sites.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, kind })
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = numericValue(node.initializer, constants)
      if (value !== null) constants.set(node.name.text, value)
    }
    ts.forEachChild(node, collect)
  }
  collect(file)
  const visit = (node) => {
    if (ts.isAwaitExpression(node)) {
      const awaited = unwrap(node.expression)
      if (ts.isCallExpression(awaited) && sleepNames.test(calleeName(awaited.expression)) && awaited.arguments.length > 0 && !isZero(awaited.arguments[0], constants)) add(node, 'sleep')
      else if (ts.isNewExpression(awaited) && calleeName(awaited.expression) === 'Promise' && promiseWithTimer(awaited, constants)) add(node, 'promise-timer')
    } else if (ts.isCallExpression(node)) {
      const root = testCallRoot(node.expression)
      if (testCalls.has(root) && node.arguments.some((arg, index) => index > 0 && raisedTimeout(arg, constants))) add(node, 'raised-timeout')
      else if (root === 'vi' && calleeName(node.expression) === 'setConfig' && node.arguments.some((arg) => raisedTimeout(arg, constants, ['testTimeout', 'hookTimeout']))) add(node, 'raised-timeout')
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return sites
}

function swiftSites(source) {
  let depth = 0 // brace depth inside `func withDeadline`'s body, 0 outside it
  let inDeadline = false
  return splitLines(source).flatMap((line, index) => {
    const code = replaceTail(line, /\/\//u)
    if (!inDeadline && /\bfunc\s+withDeadline\b/u.test(code)) inDeadline = true
    if (inDeadline) {
      depth += (code.match(/\{/gu) ?? []).length - (code.match(/\}/gu) ?? []).length
      if (depth <= 0 && code.includes('}')) inDeadline = false
      return []
    }
    return swiftWait.test(code) ? [{ line: index + 1, kind: 'swift-sleep' }] : []
  })
}

/**
 * The fixed-time waits in one file, empty for a file that is not a test.
 * @param {string} source
 * @param {string} rel
 * @returns {{ line: number, kind: 'sleep' | 'promise-timer' | 'raised-timeout' | 'swift-sleep' }[]}
 */
export function fixedTimeWaitSites(source, rel) {
  if (!isPlannedTest(rel)) return []
  if (rel.endsWith('.swift')) return swiftSites(source)
  return scriptSites(source, rel)
}

/**
 * @param {string} source
 * @param {string} rel
 */
export function fixedTimeWaitCount(source, rel) {
  return fixedTimeWaitSites(source, rel).length
}
