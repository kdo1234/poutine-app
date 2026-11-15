#!/usr/bin/env node
/**
 * UI-2 / check 116: replace inline copies of the shared helpers with the owner's export.
 *
 *   node scripts/dev/codemods/hcheck-116-shared-helpers.mjs --family slash|pad2|errno|unique|clamp [--dry-run]
 *
 * Families (each rewrites only the exact expression, never a near miss):
 *   slash   X.split('\\').join('/'), X.replaceAll('\\', '/'), X.replace(/\\/g, '/')  -> slashPath(X)
 *   pad2    String(N).padStart(2, '0')                                              -> pad2(N)
 *   errno   (E as NodeJS.ErrnoException)?.code                                      -> errnoCode(E)
 *   unique  [...new Set(X)].sort(compareCodePoints)                                 -> uniqueSorted(X)
 *   clamp   Math.min(H, Math.max(L, X)) / Math.max(L, Math.min(H, X))               -> clamp(X, L, H)
 *           only when L and H are numeric literals or named constants in `constantBounds`.
 * Scans src/ and electron/, skipping tests, generated files, node_modules and the owners.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gitBin } from '../../lib/gitBin.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const owners = {
  slash: { name: 'slashPath', file: 'src/domain/vaultPathIdentity.ts' },
  pad2: { name: 'pad2', file: 'src/domain/dateKeys.ts' },
  errno: { name: 'errnoCode', file: 'src/domain/errors.ts' },
  unique: { name: 'uniqueSorted', file: 'src/domain/uniqueSorted.ts' },
  clamp: { name: 'clamp', file: 'src/domain/clamp.ts' },
}

// Named bounds that are constants with lo <= hi at their declaration (checked by hand).
export const constantBounds = new Set([
  'maxListPageRows', 'titleCandidateLimit', 'recurringChainHeadPageLimit', 'chatToolPageMax',
  'maxSidebarWidth', 'minSidebarWidth', 'maxWorkspaceSplitPercent', 'minWorkspaceSplitPercent',
  'systemTextScaleMax', 'systemTextScaleMin', 'MAX_RADIUS', '-MAX_RADIUS',
])

function isSimpleBound(text) {
  const t = text.trim()
  return /^-?\d+(?:\.\d+)?$/.test(t) || /^[A-Z][A-Z0-9_]*(?:\[\d\])?$/.test(t) || constantBounds.has(t)
}

/** The index just after the `)` that closes the `(` at `open`, or -1. */
function closeParen(text, open) {
  let depth = 0
  let quote = null
  for (let i = open; i < text.length; i += 1) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i += 1
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth += 1
    else if (c === ')' || c === ']' || c === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

function splitArgs(text) {
  const args = []
  let depth = 0
  let quote = null
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i += 1
      else if (c === quote) quote = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth += 1
    else if (c === ')' || c === ']' || c === '}') depth -= 1
    else if (c === ',' && depth === 0) { args.push(text.slice(start, i)); start = i + 1 }
  }
  args.push(text.slice(start))
  return args.map((a) => a.trim()).filter((a, i, all) => a !== '' || i < all.length - 1)
}

function parseMath(text, at) {
  const m = /^Math\.(min|max)\(/.exec(text.slice(at, at + 12))
  if (!m) return null
  const open = at + m[0].length - 1
  const end = closeParen(text, open)
  if (end < 0) return null
  return { fn: m[1], args: splitArgs(text.slice(open + 1, end - 1)), end }
}

function rewriteClamp(text, flagged) {
  let out = ''
  let i = 0
  let count = 0
  const re = /Math\.(?:min|max)\(/g
  while (i < text.length) {
    re.lastIndex = i
    const m = re.exec(text)
    if (!m) break
    out += text.slice(i, m.index)
    const outer = parseMath(text, m.index)
    let replaced = null
    if (outer && outer.args.length === 2) {
      for (const [bi, ii] of [[0, 1], [1, 0]]) {
        const inner = outer.args[ii].startsWith('Math.') ? parseMath(outer.args[ii], 0) : null
        if (!inner || inner.fn === outer.fn || inner.end !== outer.args[ii].length || inner.args.length !== 2) continue
        const bound = outer.args[bi]
        const simpleInner = inner.args.map(isSimpleBound)
        if (simpleInner.filter(Boolean).length !== 1 || !isSimpleBound(bound)) {
          flagged.push(text.slice(m.index, outer.end).replace(/\s+/g, ' '))
          continue
        }
        const innerBound = inner.args[simpleInner.indexOf(true)]
        const value = inner.args[simpleInner.indexOf(false)]
        const [lo, hi] = outer.fn === 'min' ? [innerBound, bound] : [bound, innerBound]
        if (/^-?\d/.test(lo) && /^-?\d/.test(hi) && Number(lo) > Number(hi)) continue
        replaced = `clamp(${value}, ${lo}, ${hi})`
        break
      }
    }
    if (replaced) {
      out += replaced
      i = outer.end
      count += 1
    } else {
      out += m[0]
      i = m.index + m[0].length
    }
  }
  return { text: out + text.slice(i), count }
}

function rewritePad2(text) {
  let out = ''
  let i = 0
  let count = 0
  const re = /(?<![\w$.])String\(/g
  for (;;) {
    re.lastIndex = i
    const m = re.exec(text)
    if (!m) break
    const open = m.index + m[0].length - 1
    const end = closeParen(text, open)
    const tail = ".padStart(2, '0')"
    if (end > 0 && text.startsWith(tail, end)) {
      out += text.slice(i, m.index) + `pad2(${text.slice(open + 1, end - 1)})`
      i = end + tail.length
      count += 1
    } else {
      out += text.slice(i, m.index + m[0].length)
      i = m.index + m[0].length
    }
  }
  return { text: out + text.slice(i), count }
}

const receiver = String.raw`(?<![\w$.\]\)])([\w$]+(?:\??\.[\w$]+)*)`
const families = {
  slash: (text) => {
    let count = 0
    const fold = String.raw`(?:\.split\('\\\\'\)\.join\('\/'\)|\.replaceAll\('\\\\', '\/'\)|\.replace\(\/\\\\\/gu?, '\/'\))`
    const next = text.replace(new RegExp(receiver + fold, 'g'), (_, x) => { count += 1; return `slashPath(${x})` })
    return { text: next, count }
  },
  pad2: rewritePad2,
  errno: (text) => {
    let count = 0
    const re = /\(([\w$]+(?:\??\.[\w$]+)*) as NodeJS\.ErrnoException(?: \| (?:null|undefined))*\)\??\.code\b/g
    return { text: text.replace(re, (_, x) => { count += 1; return `errnoCode(${x})` }), count }
  },
  unique: (text) => {
    let out = ''
    let i = 0
    let count = 0
    const head = '[...new Set('
    const tail = '].sort(compareCodePoints)'
    for (;;) {
      const at = text.indexOf(head, i)
      if (at < 0) break
      const open = at + head.length - 1
      const end = closeParen(text, open)
      if (end > 0 && text.startsWith(tail, end)) {
        out += text.slice(i, at) + `uniqueSorted(${text.slice(open + 1, end - 1)})`
        i = end + tail.length
        count += 1
      } else {
        out += text.slice(i, at + head.length)
        i = at + head.length
      }
    }
    return { text: out + text.slice(i), count }
  },
  clamp: (text, flagged) => rewriteClamp(text, flagged),
}

function addImport(text, rel, name, ownerFile) {
  let spec = path.relative(path.dirname(rel), ownerFile.replace(/\.ts$/, '')).split(path.sep).join('/')
  if (!spec.startsWith('.')) spec = `./${spec}`
  const withExtension = /^import [^;]*from '\.[^']*\.ts'$/m.test(text)
  const importRe = /^import (?:type )?(?:[\w*{][^;'\n]*?|\{[^}]*\}) from '([^']+)'\n|^import '[^']+'\n/gm
  let last = 0
  for (const m of text.matchAll(importRe)) {
    if (m.index > 0 && /^(?:export|const|function|let)\b/m.test(text.slice(0, m.index))) break
    if (m[1]?.replace(/\.tsx?$/, '') === spec && /^import \{/.test(m[0]) && !/^import type/.test(m[0])) {
      if (new RegExp(String.raw`\b${name}\b`).test(m[0])) return text
      return text.slice(0, m.index) + m[0].replace(/\{\s*/, `{ ${name}, `) + text.slice(m.index + m[0].length)
    }
    last = m.index + m[0].length
  }
  return text.slice(0, last) + `import { ${name} } from '${spec}${withExtension ? '.ts' : ''}'\n` + text.slice(last)
}

function sourceFiles() {
  const out = execFileSync(gitBin, ['ls-files', 'src', 'electron'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 << 20 })
  return out.split(/\r?\n/u).filter((rel) => /\.(?:ts|tsx)$/.test(rel)
    && !/\.(?:test|generated)\./.test(rel) && !rel.startsWith('src/tests/') && !rel.includes('/__'))
}

export function main(argv) {
  const family = argv[argv.indexOf('--family') + 1]
  const dry = argv.includes('--dry-run')
  const owner = owners[family]
  if (!owner || !families[family]) { console.error('--family slash|pad2|errno|unique|clamp'); return 2 }
  let files = 0
  let sites = 0
  const flagged = []
  for (const rel of sourceFiles()) {
    if (rel === owner.file) continue
    const original = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    const { text, count } = families[family](original, flagged)
    if (count === 0) continue
    const nameClash = new RegExp(String.raw`\b(?:function|const|let|var)\s+${owner.name}\b`).test(original)
    if (nameClash) { console.log(`skip ${rel}: declares ${owner.name}`); continue }
    files += 1
    sites += count
    console.log(`${dry ? 'would change' : 'changed'} ${rel}: ${count}`)
    if (!dry) fs.writeFileSync(path.join(repoRoot, rel), addImport(text, rel, owner.name, owner.file))
  }
  console.log(`${files} files, ${sites} sites`)
  for (const f of new Set(flagged)) console.log(`left: ${f.slice(0, 99)}`)
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
