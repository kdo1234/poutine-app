#!/usr/bin/env node
/**
 * TEST-WAITS: the principle-ratchet tree counters parse through scripts/lib/parsedSource.mjs, so
 * the counters that read one file back to back share one parse.
 *
 *   node scripts/dev/codemods/test-waits-parsed-source.mjs           (dry run: prints each rewrite)
 *   node scripts/dev/codemods/test-waits-parsed-source.mjs --write
 *
 * Rewrites `ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kind)` to
 * `parsedSource(name, text, kind)` and imports parsedSource beside the typescript import.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const files = [
  'scripts/lib/setTimeoutZero.mjs',
  'scripts/lib/typeEscapes.mjs',
  'scripts/lib/voidCalls.mjs',
  'scripts/lib/weakAssertions.mjs',
  'scripts/lib/thenCalls.mjs',
  'scripts/lib/jsonParseCasts.mjs',
  'scripts/lib/uiPromiseOwned.mjs',
  'scripts/lib/directionalIcons.mjs',
  'src/tests/principleRatchets.test.ts',
]

/** The top-level arguments of the call whose `(` is at `open`, and the index of its `)`. */
function callArguments(text, open) {
  const args = []
  let depth = 0
  let start = open + 1
  let quote = null
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '\'' || char === '"' || char === '`') quote = char
    else if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') {
      depth -= 1
      if (depth === 0) {
        const last = text.slice(start, index).trim()
        if (last) args.push(last)
        return { args, close: index }
      }
    } else if (char === ',' && depth === 1) {
      args.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  throw new Error('unbalanced call')
}

export function rewrite(text, importPath) {
  let out = text
  let count = 0
  for (let at = out.indexOf('ts.createSourceFile('); at >= 0; at = out.indexOf('ts.createSourceFile(', at + 1)) {
    const open = at + 'ts.createSourceFile'.length
    const { args, close } = callArguments(out, open)
    if (args.length !== 5 || args[2] !== 'ts.ScriptTarget.Latest' || args[3] !== 'true') continue
    out = `${out.slice(0, at)}parsedSource(${args[0]}, ${args[1]}, ${args[4]})${out.slice(close + 1)}`
    count += 1
  }
  if (count === 0) return { text, count }
  const tsImport = /^import ts from 'typescript'\n/mu
  if (!tsImport.test(out)) throw new Error('no typescript import to place the parsedSource import beside')
  out = out.replace(tsImport, (line) => `${line}import { parsedSource } from '${importPath}'\n`)
  return { text: out, count }
}

if (import.meta.main) {
  const write = process.argv.includes('--write')
  for (const rel of files) {
    const full = path.join(repoRoot, rel)
    const importPath = rel.startsWith('scripts/lib/') ? './parsedSource.mjs' : path.relative(path.dirname(full), path.join(repoRoot, 'scripts/lib/parsedSource.mjs'))
    const { text, count } = rewrite(fs.readFileSync(full, 'utf8'), importPath)
    console.log(`${rel}: ${count}`)
    if (write && count > 0) fs.writeFileSync(full, text)
  }
}
