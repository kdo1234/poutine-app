import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 58 (X6 piece 2): producers publish each app error as its own notice instead of replacing
 * the vault-error list. In the files given, `setVaultErrors` becomes `showAppError`, a one-entry
 * list call `showAppError([entry])` (and a mock's `toHaveBeenCalledWith([entry])`) becomes
 * `showAppError(entry)`, and a list setter type `(errors: E[]) => void` becomes
 * `(entry: E) => void`. What it cannot decide (an updater function, a list of two entries, a
 * mock's call list) it prints for a hand edit. Run from the repo root:
 *   node scripts/dev/codemods/58-app-error-notice.mjs [--write] <file>...
 * Without --write it prints each file's changed lines.
 *
 * Its second pass (item 58, superseding errors): `--types` types each `showAppError` dependency
 * as `ShowAppError` (importing it), and `--supersedes <operation> --match <regex>` passes
 * `{ supersedes: '<operation>' }` to each showAppError call whose text matches the regex:
 *   node scripts/dev/codemods/58-app-error-notice.mjs --types [--write] <file>...
 *   node scripts/dev/codemods/58-app-error-notice.mjs --supersedes save --match 'Unable to save' [--write] <file>...
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, sep } from 'node:path'

const entryShape = '{ path: string; message: string }'
const setterType = new RegExp(String.raw`\bsetVaultErrors(\??):\s*\(\w+:\s*(${entryShape.replace(/[{}]/gu, '\\$&')}\[\]|Array<${entryShape.replace(/[{}]/gu, '\\$&')}>|AppErrorEntry\[\])\)\s*=>\s*void`, 'gu')
const listCall = /\bshowAppError(\)\.(?:toHaveBeenCalledWith|toHaveBeenLastCalledWith))?\(\s*\[/gu
const closers = { '(': ')', '[': ']', '{': '}' }

/** The index just past the string or template literal that starts at `start`. */
function skipQuoted(text, start) {
  const quote = text[start]
  let index = start + 1
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') index += 2
    else if (char === quote) return index + 1
    else if (quote === '`' && char === '$' && text[index + 1] === '{') index = skipBalanced(text, index + 1)
    else index += 1
  }
  return index
}

/** The index just past the bracket group that opens at `start`. */
function skipBalanced(text, start) {
  const stack = [closers[text[start]]]
  let index = start + 1
  while (index < text.length && stack.length > 0) {
    const char = text[index]
    if (char === '\\') index += 2
    else if (char === '\'' || char === '"' || char === '`') index = skipQuoted(text, index)
    else {
      if (closers[char]) stack.push(closers[char])
      else if (char === stack.at(-1)) stack.pop()
      index += 1
    }
  }
  return index
}

/** The top-level elements of the list `text[open..close]` (both brackets excluded). */
function listElements(text, open, close) {
  const elements = []
  let from = open + 1
  let index = from
  while (index < close) {
    const char = text[index]
    if (char === '\\') index += 2
    else if (char === '\'' || char === '"' || char === '`') index = skipQuoted(text, index)
    else if (closers[char]) index = skipBalanced(text, index)
    else if (char === ',') {
      elements.push(text.slice(from, index))
      from = index += 1
    } else index += 1
  }
  elements.push(text.slice(from, close))
  return elements.map((element) => element.trim()).filter(Boolean)
}

function lineOf(text, index) {
  return splitLines(text.slice(0, index)).length
}

/** The file with its list calls unwrapped, and the lines left for a hand edit. */
export function toAppErrorNotice(source) {
  let text = source.replace(setterType, (_match, optional, type) => `showAppError${optional}: (entry: ${type.startsWith('Array<') ? entryShape : type.slice(0, -2)}) => void`)
  text = text.replace(/\bsetVaultErrors\b/gu, 'showAppError')
  const undecided = []
  let out = ''
  let last = 0
  for (const match of text.matchAll(listCall)) {
    if (match.index < last) continue
    const open = match.index + match[0].length - 1
    const end = skipBalanced(text, open)
    const after = text.slice(end).match(/^\s*\)/u)
    const elements = listElements(text, open, end - 1)
    if (!after || elements.length !== 1) {
      undecided.push(lineOf(text, match.index))
      continue
    }
    out += text.slice(last, open) + elements[0]
    last = end
  }
  text = out + text.slice(last)
  splitLines(text).forEach((line, index) => {
    if (/\bshowAppError\(\s*\(|\bshowAppError\(\s*current\b|showAppError\)\.mock\.calls|showAppError\.mock\.calls/u.test(line)) undecided.push(index + 1)
  })
  return { text, undecided: [...new Set(undecided)].sort((a, b) => a - b) }
}

const showAppErrorType = /\bshowAppError(\??):\s*\(entry:\s*(?:\{ path: string; message: string \}|AppErrorEntry)\)\s*=>\s*void/gu
const errorModule = 'src/services/vaultFileErrorMessage'

/** The file with each showAppError dependency typed ShowAppError, imported from the entry module. */
export function toShowAppErrorType(source, file) {
  let text = source.replace(showAppErrorType, (_match, optional) => `showAppError${optional}: ShowAppError`)
  if (text === source || /\bShowAppError\b[^\n]*from '[^']*vaultFileErrorMessage'/u.test(text)) return { text, undecided: [] }
  const existing = /^import (type )?\{([^}]*)\} from '([^']*vaultFileErrorMessage)'/mu.exec(text)
  if (existing) {
    const names = `${existing[2].trim()}, ${existing[1] ? '' : 'type '}ShowAppError`
    text = text.replace(existing[0], `import ${existing[1] ?? ''}{ ${names} } from '${existing[3]}'`)
  } else {
    let path = relative(dirname(file), errorModule).split(sep).join('/')
    if (!path.startsWith('.')) path = `./${path}`
    const imports = [...text.matchAll(/^import [^\n]*\n/gmu)].at(-1)
    const at = imports ? imports.index + imports[0].length : 0
    text = `${text.slice(0, at)}import type { ShowAppError } from '${path}'\n${text.slice(at)}`
  }
  return { text, undecided: [] }
}

const showAppErrorCall = /\bshowAppError\(/gu

/** The file with `{ supersedes: operation }` passed to each one-argument showAppError call matching `match`. */
export function withSupersedes(source, operation, match) {
  let out = ''
  let last = 0
  for (const call of source.matchAll(showAppErrorCall)) {
    const open = call.index + call[0].length - 1
    const end = skipBalanced(source, open)
    const args = listElements(source, open, end - 1)
    if (args.length !== 1 || !match.test(source.slice(call.index, end))) continue
    const close = end - 1
    const head = source.slice(open + 1, close).trimEnd()
    out += `${source.slice(last, open + 1)}${head.replace(/,$/u, '')}, { supersedes: '${operation}' }${source.slice(open + 1 + head.length, close).replace(/^,/u, '')}`
    last = close
  }
  return { text: out + source.slice(last), undecided: [] }
}

function argValue(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function main() {
  const write = process.argv.includes('--write')
  const operation = argValue('--supersedes')
  const match = argValue('--match')
  const valued = new Set([operation, match].filter(Boolean))
  const files = process.argv.slice(2).filter((arg) => !arg.startsWith('--') && !valued.has(arg))
  const transform = process.argv.includes('--types')
    ? toShowAppErrorType
    : operation ? (source) => withSupersedes(source, operation, new RegExp(match ?? '', 'u')) : toAppErrorNotice
  let changed = 0
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const { text, undecided } = transform(source, file)
    if (undecided.length > 0) console.log(`${file}: hand edit at lines ${undecided.join(', ')}`)
    if (text === source) continue
    changed += 1
    if (write) writeFileSync(file, text)
    else {
      const before = splitLines(source)
      const after = splitLines(text)
      const diff = after.filter((line, index) => line !== before[index]).length
      console.log(`${file}: ${diff} changed lines`)
    }
  }
  console.log(`${write ? 'wrote' : 'would change'} ${changed} of ${files.length} files`)
}

if (import.meta.main) main()
