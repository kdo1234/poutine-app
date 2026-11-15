// Rewrites `recv.replace(/c+$/, '')` (a quadratic trailing trim) to a call of the linear helpers in
// src/domain/trailingTrim.ts. Usage: node trailing-trim-regex.mjs [--apply] <file>...
import fs from 'node:fs'
import path from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const apply = process.argv.includes('--apply')
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const RULES = [
  [String.raw`\/+$`, 'trimTrailingSlashes', null],
  [String.raw`\n+$`, 'trimTrailingChar', `'\\n'`],
  [String.raw`=+$`, 'trimTrailingChar', `'='`],
  [String.raw`0+$`, 'trimTrailingChar', `'0'`],
  [String.raw`\s+$`, 'trimTrailingWhitespace', null],
]
const isId = (c) => c !== undefined && /[\w$]/.test(c)

function receiverStart(src, end) {
  let i = end
  for (;;) {
    if (src[i - 1] === ')') {
      let depth = 0
      let j = i - 1
      for (; j >= 0; j -= 1) {
        if (src[j] === ')') depth += 1
        else if (src[j] === '(') { depth -= 1; if (depth === 0) break }
      }
      if (j < 0) return -1
      if (!isId(src[j - 1])) return i === end ? -1 : i
      i = j
    }
    let k = i
    while (isId(src[k - 1])) k -= 1
    if (k === i) return i === end ? -1 : i
    i = k
    if (src[i - 1] === '.' && isId(src[i - 2]) || src[i - 1] === '.' && src[i - 2] === ')') { i -= 1; continue }
    if (src[i - 1] === '.' && src[i - 2] === '?') { i -= 2; continue }
    return i
  }
}

for (const file of files) {
  let src = fs.readFileSync(file, 'utf8')
  const used = new Set()
  let count = 0
  for (const [body, fn, extra] of RULES) {
    for (const flags of ['u', '']) {
      const needle = `.replace(/${body}/${flags}, '')`
      let at = src.indexOf(needle)
      while (at !== -1) {
        const start = receiverStart(src, at)
        if (start < 0) { process.stdout.write(`SKIP ${file} offset ${at}\n`); at = src.indexOf(needle, at + 1); continue }
        const recv = src.slice(start, at)
        const call = `${fn}(${recv}${extra ? `, ${extra}` : ''})`
        src = src.slice(0, start) + call + src.slice(at + needle.length)
        used.add(fn); count += 1
        at = src.indexOf(needle, start + 1)
      }
    }
  }
  if (!count) continue
  const rel = path.relative(path.dirname(file), 'src/domain/trailingTrim').split(path.sep).join('/')
  const spec = rel.startsWith('.') ? rel : `./${rel}`
  const lines = splitLines(src)
  let last = -1
  let n = 0
  while (n < lines.length) {
    if (/^import\b/.test(lines[n]) && /from '[^']+'$|^import '[^']+'$/.test(lines[n])) last = n
    else if (/^import\b/.test(lines[n])) { let m = n; while (!/from '[^']+'$/.test(lines[m])) m += 1; last = m; n = m }
    else if (/^(export|const|function|type|interface)\b/.test(lines[n])) break
    n += 1
  }
  lines.splice(last + 1, 0, `import { ${[...used].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from '${spec}'`)
  process.stdout.write(`${apply ? 'EDIT' : 'WOULD EDIT'} ${file}: ${count}\n`)
  if (apply) fs.writeFileSync(file, lines.join('\n'))
}
