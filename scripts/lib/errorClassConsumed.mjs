import { splitLines } from './splitLines.mjs'
// W6b (concern-owners check `error-class-consumed`): every exported TypeScript error class is told
// apart somewhere. A class earns its place when non-test code checks `instanceof` it, or when it
// carries a `code` (own or inherited) that a caller can read without knowing the class (decision 6:
// an error R14 maps to a user-facing message gets a code). A class that is only thrown is a plain
// Error with extra ceremony: its fields reach nobody, and across IPC only its message survives.
// Fifteen such classes (VaultNotMountedError, RateLimitedError, ...) were deleted for it (item 58).
import { readFileSync } from 'node:fs'

const exportedClass = /^export (?:abstract )?class (\w+)(?:<[^>\n]*>)? extends (\w+)\b/gmu
const codeMemberAt = /(?<=\s)(?:(?:public|protected|readonly|override|declare)\s+)*code\??\s*[:=]/gu

/**
 * True when a line-start whitespace run leads to a `code` member (own or after modifiers). The
 * whitespace may span lines. Same strings as `/^\s+(?:(?:public|...)\s+)*code\??\s*[:=]/mu`,
 * which retries every line start through a blank run. Here each `code` candidate looks back over
 * the whitespace before it once: the run must start the text or hold a line terminator that is not
 * its last character.
 */
export function hasCodeMember(body) {
  codeMemberAt.lastIndex = 0
  for (let match = codeMemberAt.exec(body); match; match = codeMemberAt.exec(body)) {
    let start = match.index
    while (start > 0 && /\s/u.test(body[start - 1])) start -= 1
    if (start === 0) return true
    for (let at = start; at < match.index - 1; at++) if (/[\n\r\u2028\u2029]/u.test(body[at])) return true
    codeMemberAt.lastIndex = match.index + 1
  }
  return false
}

/** True for a test or test-helper file, whose instanceof checks and classes do not count. */
const isTestSource = (rel) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel) || /(?:^|\/)(?:test|tests|__tests__)\//u.test(rel)

/** The class body from its opening brace to the first column-0 closing brace. */
function classBody(text, start) {
  const open = text.indexOf('{', start)
  if (open < 0) return ''
  const close = text.indexOf('\n}', open)
  return text.slice(open, close < 0 ? text.length : close)
}

/** The exported error classes of `files`, with whether each declares a `code` member. */
export function exportedErrorClasses(files) {
  const classes = []
  for (const { rel, text } of files) {
    if (isTestSource(rel)) continue
    exportedClass.lastIndex = 0
    for (let match = exportedClass.exec(text); match; match = exportedClass.exec(text)) {
      classes.push({
        name: match[1],
        base: match[2],
        rel,
        line: splitLines(text.slice(0, match.index)).length,
        ownCode: hasCodeMember(classBody(text, match.index)),
      })
    }
  }
  const byName = new Map(classes.map((entry) => [entry.name, entry]))
  const isError = (entry, seen = new Set()) => {
    if (seen.has(entry.name)) return false
    seen.add(entry.name)
    const base = byName.get(entry.base)
    return base ? isError(base, seen) : /Error$/u.test(entry.base)
  }
  const hasCode = (entry, seen = new Set()) => {
    if (entry.ownCode) return true
    if (seen.has(entry.name)) return false
    seen.add(entry.name)
    const base = byName.get(entry.base)
    return base ? hasCode(base, seen) : false
  }
  return classes.filter((entry) => isError(entry)).map((entry) => ({ ...entry, coded: hasCode(entry) }))
}

/**
 * Problems for `files` ({ rel, path, ext } of every scanned source): the classes come from the
 * TypeScript files, the instanceof consumers from every script too (scripts/learn-pack-build.mjs
 * tells CurriculumValidationError apart).
 */
export function errorClassConsumedProblems(files) {
  const sources = files.map(({ rel, path }) => {
    try {
      return { rel, text: readFileSync(path, 'utf8') }
    } catch {
      return { rel, text: '' }
    }
  })
  const consumed = new Set()
  for (const { rel, text } of sources) {
    if (isTestSource(rel)) continue
    for (const match of text.matchAll(/\binstanceof\s+(\w+)/gu)) consumed.add(match[1])
  }
  return exportedErrorClasses(sources.filter(({ rel }) => /\.(?:ts|tsx|mts)$/u.test(rel)))
    .filter((entry) => !entry.coded && !consumed.has(entry.name))
    .map((entry) => `error-class-consumed: ${entry.rel}:${entry.line} ${entry.name} is only thrown: no non-test code checks instanceof ${entry.name} and it carries no code. Throw a plain Error, or give it a code a caller reads (W6b).`)
}
