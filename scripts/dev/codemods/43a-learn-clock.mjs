#!/usr/bin/env node
// One-off codemod (item 43a, R4c / LR13): moves a file's raw clock reads onto the clock owner
// (src/domain/dateKeys.ts). `localDateKey(new Date())` becomes Learn's day `learnDayKey()`
// (src/domain/cardScheduling.ts) when --learn is given, `new Date()` becomes `nowDate()` and
// `Date.now()` becomes `nowMs()`; the imports follow, and a `localDateKey` import left unused is
// dropped. A file that already uses one of the new names as an identifier (not a `.name` access or an `name:` key) is skipped and reported.
// --date-key-default only drops the argument of `localDateKey(new Date())`: its default is the owner's now.
// Usage: node scripts/dev/codemods/43a-learn-clock.mjs [--dry-run] [--learn | --date-key-default] <file>...
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, sep } from 'node:path'

const ownerModules = { clock: 'src/domain/dateKeys', learn: 'src/domain/cardScheduling' }

const importLines = /^import [^\n]*(?:\n(?!import )[^\n]*)*? from '[^']+'\n/gmu

function modulePath(fromRel, toRel) {
  const path = relative(dirname(fromRel), toRel).split(sep).join('/')
  return path.startsWith('.') ? path : `./${path}`
}

function escapeForPattern(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function importPattern(specifier) {
  return new RegExp(`^import \\{([^}]*)\\} from '${escapeForPattern(specifier)}'\\n`, 'mu')
}

function addNamedImport(source, specifier, names) {
  if (names.length === 0) return source
  const existing = importPattern(specifier).exec(source)
  if (existing) {
    const merged = [...new Set([...existing[1].split(',').map((name) => name.trim()).filter(Boolean), ...names])].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
    return source.replace(existing[0], `import { ${merged.join(', ')} } from '${specifier}'\n`)
  }
  const imports = [...source.matchAll(importLines)]
  const last = imports.at(-1)
  const line = `import { ${[...names].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join(', ')} } from '${specifier}'\n`
  if (!last) return line + source
  const end = last.index + last[0].length
  return source.slice(0, end) + line + source.slice(end)
}

function dropUnusedImport(source, name) {
  const body = source.replace(importLines, '')
  if (new RegExp(`\\b${name}\\b`, 'u').test(body)) return source
  return source.replace(/^import \{([^}]*)\} from '([^']+)'\n/gmu, (whole, list, specifier) => {
    const names = list.split(',').map((part) => part.trim()).filter(Boolean)
    if (!names.includes(name)) return whole
    const left = names.filter((part) => part !== name)
    return left.length === 0 ? '' : `import { ${left.join(', ')} } from '${specifier}'\n`
  })
}

/** The file's text with its raw clock reads on the owner, or `{ skipped }` when a new name is taken. */
export function moveOntoClock(source, rel, { learn = false, dateKeyDefault = false } = {}) {
  if (dateKeyDefault) return { text: source.replace(/\blocalDateKey\(new Date\(\)\)/gu, 'localDateKey()') }
  const body = source.replace(importLines, '')
  const taken = ['nowDate', 'nowMs', ...(learn ? ['learnDayKey'] : [])]
    .filter((name) => new RegExp(`(?<![.\\w])${name}\\b(?!\\s*:)`, 'u').test(body))
  if (taken.length > 0) return { skipped: taken }
  let text = source
  const learnNames = []
  if (learn && /\blocalDateKey\(new Date\(\)\)/u.test(text)) {
    text = text.replace(/\blocalDateKey\(new Date\(\)\)/gu, 'learnDayKey()')
    learnNames.push('learnDayKey')
  }
  const clockNames = []
  if (/\bnew Date\(\)/u.test(text)) {
    text = text.replace(/\bnew Date\(\)/gu, 'nowDate()')
    clockNames.push('nowDate')
  }
  if (/\bDate\.now\(\)/u.test(text)) {
    text = text.replace(/\bDate\.now\(\)/gu, 'nowMs()')
    clockNames.push('nowMs')
  }
  if (text === source) return { text }
  if (rel !== `${ownerModules.learn}.ts`) text = addNamedImport(text, modulePath(rel, ownerModules.learn), learnNames)
  if (rel !== `${ownerModules.clock}.ts`) text = addNamedImport(text, modulePath(rel, ownerModules.clock), clockNames)
  return { text: dropUnusedImport(text, 'localDateKey') }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const learn = args.includes('--learn')
  const dateKeyDefault = args.includes('--date-key-default')
  for (const rel of args.filter((arg) => !arg.startsWith('--'))) {
    const source = readFileSync(rel, 'utf8')
    const result = moveOntoClock(source, rel, { learn, dateKeyDefault })
    if (result.skipped) {
      console.log(`skip ${rel}: declares ${result.skipped.join(', ')}`)
      continue
    }
    if (result.text === source) continue
    console.log(`${dryRun ? 'would change' : 'changed'} ${rel}`)
    if (!dryRun) writeFileSync(rel, result.text)
  }
}
