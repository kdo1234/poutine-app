/**
 * NC-6: AppErrorEntry becomes a code entry (src/services/vaultFileErrorMessage.ts). Callers that
 * built an entry from a sentence now say which code it is; the sentence lives in the copy owner
 * (src/domain/appNotices.ts, appErrorCopyTable), which this script reads to map sentence -> code.
 *   1. a fixed sentence passed as a builder's fallback (or a local wrapper's) becomes its code;
 *   2. `showAppError({ path: P, message: '<a table sentence>' }` becomes appErrorCodeEntry('<code>', P);
 *   3. any other single-line `showAppError({ path: P, message: M }` (text another owner built) becomes
 *      appErrorDetailEntry(P, M).
 * What it cannot decide (templated sentences, multi-line entries, saveErrorEntry hooks) is left for hand edits.
 * Run from the repo root: node scripts/dev/codemods/nc6-app-error-code-entry.mjs [--dry]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

const dry = process.argv.includes('--dry')
// --tests also converts the tests' hand-built entries (only the `showAppError({ path, message })` forms).
const withTests = process.argv.includes('--tests')
const owner = 'src/services/vaultFileErrorMessage'

const rows = new Map()
for (const m of readFileSync('src/domain/appNotices.ts', 'utf8').matchAll(/^  '([a-z-]+)': (?:'((?:[^'\\]|\\.)*)'|"([^"]*)"),$/gmu)) {
  rows.set((m[2] ?? m[3]).replace(/\\'/gu, "'"), m[1])
}

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.tsx?$/u.test(name) && (withTests || !/\.test\.tsx?$/u.test(name)) && !path.endsWith('.generated.ts')) out.push(path)
  }
  return out
}

const builderCall = /\b(appErrorEntry|vaultWriteErrorEntry|reportCardError|reportError|persistStudy|showStartError)\(/u
const quoted = (sentence) => [`'${sentence.replace(/'/gu, "\\'")}'`, `"${sentence}"`]

function addImport(text, file, name) {
  const specifier = relative(dirname(file), owner).replace(/^(?!\.)/u, './')
  const existing = new RegExp(String.raw`import (type )?\{([^}]*)\} from '${specifier.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}'`, 'u')
  const m = existing.exec(text)
  if (m && !m[1]) {
    if (new RegExp(String.raw`\b${name}\b`, 'u').test(m[2])) return text
    return text.replace(existing, `import {${m[2].trimEnd()}, ${name} } from '${specifier}'`.replace('{ ', '{ ').replace(/\{,/u, '{'))
  }
  const imports = [...text.matchAll(/^import [^\n]*from '[^']+'$/gmu)]
  const last = imports.at(-1)
  const at = last ? last.index + last[0].length : 0
  return `${text.slice(0, at)}\nimport { ${name} } from '${specifier}'${text.slice(at)}`
}

let total = 0
for (const file of sources('src')) {
  const before = readFileSync(file, 'utf8')
  if (file === `${owner}.ts` || file === 'src/domain/appNotices.ts') continue
  let text = before
  const need = new Set()
  for (const [sentence, code] of rows) {
    for (const lit of quoted(sentence)) {
      // 2: a whole entry with a fixed sentence
      const entry = new RegExp(String.raw`(?<=showAppError\()\{ path(?:: ([^{}\n]+?))?, message: ${lit.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} \}`, 'gu')
      text = text.replace(entry, (_, p) => { need.add('appErrorCodeEntry'); return `appErrorCodeEntry('${code}', ${p ?? 'path'})` })
      // 1: the sentence as a builder or wrapper fallback argument
      const arg = new RegExp(String.raw`(, )${lit.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}([,)])`, 'gu')
      text = text.replace(/^[^\n]*$/gmu, (line) => (builderCall.test(line) ? line.replace(arg, (_, a, b) => `${a}'${code}'${b}`) : line))
    }
  }
  // 3: text another owner built
  text = text.replace(/(?<=showAppError\()\{ path(?:: ([^{}\n]+?))?, message(?:: ([^{}\n]+?))? \}/gu, (all, p, m) => {
    if (/^\s*$/u.test(all)) return all
    need.add('appErrorDetailEntry')
    return `appErrorDetailEntry(${p ?? 'path'}, ${m ?? 'message'})`
  })
  if (text === before) continue
  for (const name of need) text = addImport(text, file, name)
  total++
  console.log(`${dry ? 'would change' : 'changed'} ${file}`)
  if (!dry) writeFileSync(file, text)
}
console.log(`${total} files`)
