#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 58 (R14 D#3): the inline `x instanceof Error ? x.message : String(x)`
 * conversions are one shared helper, `errorMessage` in src/domain/errors.ts.
 *
 *   node scripts/dev/codemods/58-inline-error-message.mjs         # dry run
 *   node scripts/dev/codemods/58-inline-error-message.mjs --write
 *
 * Production files only (test doubles keep their own shapes). A file that
 * declares its own `errorMessage` is skipped and reported, so the shared
 * import never collides with a local.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const ternary = /\b([A-Za-z_$][\w$]*) instanceof Error \? \1\.message : String\(\1\)/gu
const ternaryOr = /\b([A-Za-z_$][\w$]*) instanceof Error \? \1\.message : ('[^'\n]*'|"[^"\n]*")/gu
const localDeclaration = /\b(?:function|const|let|var) errorMessage(?:Or)?\b/u
const errorsImport = /import\s*(type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]*domain\/errors(?:\.ts)?)['"];?/u
// Any import that already binds the helper (directly from domain/errors, through a
// re-export such as aiCore, or as a default import) means a fresh import would double-bind it.
const anyImportOf = (name) => new RegExp(`^import\\s+(?!type\\b)(?:${name}\\b|[\\s\\S]*?\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"][^'"]+['"]);?[ \\t]*$`, 'mu')
// Import statements anchored on the module specifier so one without a trailing semicolon
// cannot make the match over-span into the next statement.
const importStatement = /^import\s+[\s\S]*?from\s*['"][^'"]+['"];?[ \t]*$|^import\s*['"][^'"]+['"];?[ \t]*$/gmu

function* prodFiles(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      yield* prodFiles(full)
      continue
    }
    if (!/\.tsx?$/u.test(name)) continue
    if (/\.(?:test|spec)\.tsx?$/u.test(name)) continue
    if (name.endsWith('.generated.ts')) continue
    yield full
  }
}

function relativeErrorsSpecifier(file) {
  const rel = path.relative(path.dirname(file), path.join(repoRoot, 'src/domain/errors')).split(path.sep).join('/')
  const specifier = rel.startsWith('.') ? rel : `./${rel}`
  // Some converted files are loaded by Node directly (learn builders, corpus runners and
  // what they pull in, e.g. electron/atomicWrite.ts); Node's ESM resolution needs the
  // extension, and allowImportingTsExtensions makes it legal everywhere.
  return `${specifier}.ts`
}

function ensureImport(text, file, name) {
  // Any existing value binding of the helper wins first, even when the file also has a
  // domain/errors import it could merge into (aiProviders binds errorMessage through aiCore).
  if (anyImportOf(name).test(text)) return { text }
  const existing = text.match(errorsImport)
  if (existing && !existing[1]) {
    return { text: text.replace(errorsImport, (whole, _type, names) => whole.replace(names, ` ${name},${names.replace(/^\s*/u, ' ')}`)) }
  }
  // `import type { <name> }` cannot carry the value, and a second import of the
  // same name is a duplicate binding: leave the file for hand edits.
  if (existing && new RegExp(`\\b${name}\\b`, 'u').test(existing[2])) return { skip: true }
  const imports = [...text.matchAll(importStatement)]
  const statement = `import { ${name} } from '${relativeErrorsSpecifier(file)}'\n`
  if (imports.length === 0) return { text: statement + text }
  const last = imports[imports.length - 1]
  // `$` stops before the line's newline; insert after it so the new statement gets its own line.
  let insertAt = last.index + last[0].length
  if (text[insertAt] === '\r' && text[insertAt + 1] === '\n') insertAt += 2
  else if (text[insertAt] === '\n') insertAt += 1
  return { text: text.slice(0, insertAt) + statement + text.slice(insertAt) }
}

const write = process.argv.includes('--write')
const showIndex = process.argv.indexOf('--show')
const showOnly = showIndex === -1 ? null : process.argv[showIndex + 1]
const skipped = []
let changedFiles = 0
let replacements = 0

for (const root of ['src', 'electron']) {
  for (const file of prodFiles(path.join(repoRoot, root))) {
    const rel = path.relative(repoRoot, file)
    if (showOnly && rel !== showOnly) continue
    const before = readFileSync(file, 'utf8')
    const hits = (before.match(ternary)?.length ?? 0) + (before.match(ternaryOr)?.length ?? 0)
    if (hits === 0) continue
    if (localDeclaration.test(before)) {
      skipped.push(rel)
      continue
    }
    let text = before.replace(ternary, 'errorMessage($1)')
    if (text !== before) {
      const result = ensureImport(text, file, 'errorMessage')
      if (result.skip) {
        skipped.push(rel)
        continue
      }
      text = result.text
    }
    const beforeOr = text
    text = text.replace(ternaryOr, 'errorMessageOr($1, $2)')
    if (text !== beforeOr) {
      const result = ensureImport(text, file, 'errorMessageOr')
      if (result.skip) {
        skipped.push(rel)
        continue
      }
      text = result.text
    }
    const after = text
    if (after === before) continue
    changedFiles += 1
    replacements += hits
    if (showOnly) {
      const beforeLines = splitLines(before)
      const afterLines = splitLines(after)
      let line = 0
      while (line < beforeLines.length && beforeLines[line] === afterLines[line]) line += 1
      const from = Math.max(0, line - 2)
      console.log(`--- ${rel} (first changed line ${line + 1}, ${hits} conversions)`)
      console.log(afterLines.slice(from, from + 8).map((l, i) => `${from + i + 1}: ${l}`).join('\n'))
      const site = after.match(/[^\n]*errorMessage\([A-Za-z_$][\w$]*\)[^\n]*/u)
      if (site) console.log(`converted site: ${site[0].slice(0, 160)}`)
      continue
    }
    console.log(`${rel}: ${hits}`)
    if (write) writeFileSync(file, after)
  }
}

console.log(`\n${replacements} conversions in ${changedFiles} files${write ? '' : ' (dry run)'}`)
if (skipped.length > 0) console.log(`skipped (local errorMessage declaration, fix by hand):\n  ${skipped.join('\n  ')}`)
