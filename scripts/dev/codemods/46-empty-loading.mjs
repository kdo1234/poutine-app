#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 46 (#8, UI-1): empty states onto EmptyState, one ellipsis style.
 *
 * 1. A raw `<p|small|div|span className="…">text</…>` whose class list holds `dock-empty` or an
 *    empty-state class (`*-empty`, `*-empty-state`, `eval-empty-*`) and whose content is one line
 *    of text or one `{expression}` becomes `<EmptyState>`: `dock-empty` is dropped (EmptyState
 *    renders it), any other class stays as its className, and EmptyState is imported from the
 *    file's FormAtoms import (or a new one). Listbox option rows (`role="option"`) and table cells
 *    are left for hand edits.
 * 2. `poutine/one-ellipsis` is applied through ESLint's fixer: the last `...` of a string, template
 *    chunk or JSX text that ends in a word becomes `…`.
 *
 * Dry run by default (prints each rewrite); pass --write to apply.
 *
 *   node scripts/dev/codemods/46-empty-loading.mjs [--write]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { ESLint } from 'eslint'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
const formAtoms = path.join(repoRoot, 'src/components/FormAtoms.tsx')
const exempt = new Set(['src/components/FormAtoms.tsx', 'src/components/NoVaultEmptyState.tsx'])

const emptyToken = /^(dock-empty|eval-empty-[\w-]+|(?!is-empty$)[\w-]+-empty(-state)?)$/
const rawEmpty = /<(p|small|div|span) className="([^"]+)">([^<{\n]+|\{[^{}\n]+\})<\/\1>/g

function sourceFiles() {
  return splitLines(execFileSync(gitBin, ['ls-files', 'src/*.tsx'], { cwd: repoRoot, encoding: 'utf8' })
    ).filter((file) => file && !file.includes('.test.') && !file.startsWith('src/test/') && !exempt.has(file))
}

function importEmptyState(text, file) {
  const named = /import \{([^}]*)\} from '([^']*\/FormAtoms)'/.exec(text)
  if (named) {
    if (/\bEmptyState\b/.test(named[1])) return text
    const names = named[1].split(',').map((name) => name.trim()).filter(Boolean)
    names.push('EmptyState')
    names.sort((a, b) => a.localeCompare(b, 'en'))
    return text.replace(named[0], `import { ${names.join(', ')} } from '${named[2]}'`)
  }
  let relative = path.relative(path.dirname(path.join(repoRoot, file)), formAtoms).replace(/\.tsx$/, '')
  if (!relative.startsWith('.')) relative = `./${relative}`
  const imports = [...text.matchAll(/^import [^\n]*\n/gm)]
  const last = imports.at(-1)
  const at = last ? last.index + last[0].length : 0
  return `${text.slice(0, at)}import { EmptyState } from '${relative}'\n${text.slice(at)}`
}

let changed = 0
for (const file of sourceFiles()) {
  const absolute = path.join(repoRoot, file)
  const before = readFileSync(absolute, 'utf8')
  let count = 0
  let after = before.replace(rawEmpty, (whole, _tag, classes, content) => {
    const tokens = classes.split(/\s+/)
    if (!tokens.some((token) => emptyToken.test(token))) return whole
    const rest = tokens.filter((token) => token !== 'dock-empty')
    count += 1
    const replacement = `<EmptyState${rest.length ? ` className="${rest.join(' ')}"` : ''}>${content.trim()}</EmptyState>`
    console.log(`${file}: ${whole}\n  -> ${replacement}`)
    return replacement
  })
  if (count === 0) continue
  after = importEmptyState(after, file)
  changed += count
  if (write) writeFileSync(absolute, after)
}
console.log(`${changed} empty state(s) ${write ? 'rewritten' : 'to rewrite'}`)

const eslint = new ESLint({ cwd: repoRoot, fix: write, ruleFilter: ({ ruleId }) => ruleId === 'poutine/one-ellipsis' })
const results = await eslint.lintFiles(['src', 'electron'])
let dots = 0
for (const result of results) {
  const found = result.messages.filter((message) => message.ruleId === 'poutine/one-ellipsis').length
  if (found === 0 && result.output === undefined) continue
  dots += found
  if (!write) console.log(`${path.relative(repoRoot, result.filePath)}: ${found} three-dot ending(s)`)
}
if (write) await ESLint.outputFixes(results)
console.log(write ? 'three-dot endings fixed' : `${dots} three-dot ending(s) to fix`)
