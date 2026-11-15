/**
 * NC-6: tests that asserted `showAppError` was called with `{ path, message }` (or an
 * `expect.objectContaining` of those fields) now assert what the tray shows, through
 * `shownAppError` (src/test/shownAppError.ts). The first argument of each
 * `expect(<...showAppError>).toHave...CalledWith(` is rewritten; other lines are left alone.
 *   node scripts/dev/codemods/nc6-shown-app-error-tests.mjs [--dry]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const dry = process.argv.includes('--dry')
const helper = 'src/test/shownAppError'

function tests(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) tests(path, out)
    else if (/\.test\.tsx?$/u.test(name)) out.push(path)
  }
  return out
}

/** The index just past the `}` or `)` that closes the bracket at `open`. */
function closeOf(text, open) {
  let depth = 0
  let i = open
  while (i < text.length) {
    const c = text[i]
    if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) return i + 1 }
    else if (c === "'" || c === '"' || c === '`') {
      i++
      while (i < text.length && text[i] !== c) i += text[i] === '\\' ? 2 : 1
    }
    i++
  }
  return -1
}

const call = /showAppError\)\.toHave\w*With\(/gu
let changed = 0
for (const file of tests('src')) {
  const before = readFileSync(file, 'utf8')
  let text = before
  let out = ''
  let at = 0
  let touched = false
  for (const m of before.matchAll(call)) {
    const start = m.index + m[0].length
    if (start < at) continue
    let end
    let inner
    if (before.startsWith('expect.objectContaining(', start)) {
      end = closeOf(before, start + 'expect.objectContaining'.length)
      inner = before.slice(start + 'expect.objectContaining('.length, end - 1)
    } else if (before[start] === '{') {
      end = closeOf(before, start)
      inner = before.slice(start, end)
    } else continue
    if (end < 0 || !/\bmessage\b/u.test(inner) || /\bcode\b/u.test(inner)) continue
    out += before.slice(at, start) + `shownAppError(${inner})`
    at = end
    touched = true
  }
  if (!touched) continue
  text = out + before.slice(at)
  const specifier = relative(dirname(file), helper).replace(/^(?!\.)/u, './')
  if (!text.includes(`'${specifier}'`)) {
    const last = [...text.matchAll(/^import [^\n]*from '[^']+'$/gmu)].at(-1)
    const at = last ? last.index + last[0].length : 0
    text = `${text.slice(0, at)}\nimport { shownAppError } from '${specifier}'${text.slice(at)}`
  }
  changed++
  console.log(`${dry ? 'would change' : 'changed'} ${file}`)
  if (!dry) writeFileSync(file, text)
}
console.log(`${changed} files`)
