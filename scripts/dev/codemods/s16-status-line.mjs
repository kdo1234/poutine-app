#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * S16 (ledger 517): every raw `<small className="settings-status-message ...">` in src/components becomes the
 * StatusLine primitive (src/components/FormAtoms.tsx); the failure class becomes its `error` prop.
 * Dry run by default (prints the count per file); pass --write to apply. A shape it can't read is listed, not changed.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
/** The className attribute shapes, each mapped to the StatusLine attributes it becomes. */
const shapes = [
  [/className="settings-status-message is-error"/u, () => 'error'],
  [/className="settings-status-message is-error ([\w-]+)"/u, (m) => `error className="${m[1]}"`],
  [/className="settings-status-message"/u, () => ''],
  [/className=\{cx\('settings-status-message', 'is-error'\)\}/u, () => 'error'],
  [/className=\{cx\('settings-status-message', (.+?) && 'is-error'\)\}/u, (m) => `error={${m[1]}}`],
  [/className=\{(.+?) \? 'settings-status-message is-error' : 'settings-status-message'\}/u, (m) => `error={${m[1]}}`],
]

export function convert(source) {
  let out = ''
  let rest = source
  let count = 0
  const unread = []
  for (;;) {
    const at = rest.search(/<small className=[^>]*settings-status-message/u)
    if (at === -1) break
    out += rest.slice(0, at)
    rest = rest.slice(at)
    const tagEnd = rest.indexOf('>')
    const tag = rest.slice(0, tagEnd + 1)
    const shape = shapes.find(([re]) => re.test(tag))
    const close = rest.indexOf('</small>')
    if (!shape || close === -1) { unread.push(tag); out += tag; rest = rest.slice(tag.length); continue }
    const [re, attrs] = shape
    const replacement = attrs(tag.match(re))
    const opened = tag.replace(re, replacement).replace('<small', '<StatusLine').replace(/ {2,}/gu, ' ').replace(' >', '>')
    out += opened + rest.slice(tag.length, close) + '</StatusLine>'
    rest = rest.slice(close + '</small>'.length)
    count += 1
  }
  out += rest
  if (count > 0 && !/\bStatusLine\b[^\n]*from '\.\/FormAtoms'/u.test(out)) {
    const formAtoms = out.match(/import \{([^}]*)\} from '\.\/FormAtoms'/u)
    if (formAtoms) out = out.replace(formAtoms[0], `import {${formAtoms[1].trimEnd()}, StatusLine } from './FormAtoms'`)
    else out = `import { StatusLine } from './FormAtoms'\n${out}`
  }
  // A file whose only cx() call was the status line no longer needs cx.
  if (!/\bcx\(/u.test(out)) out = out.replace(/^import \{ cx \} from '\.\.\/app\/uiText'\n/mu, '')
  return { out, count, unread }
}

if (import.meta.main) {
  const files = splitLines(execFileSync(gitBin, ['grep', '-l', '-e', 'settings-status-message', '-e', 'StatusLine', '--', 'src/components/*.tsx'], { cwd: repoRoot, encoding: 'utf8' })
    ).filter((file) => file && !file.endsWith('FormAtoms.tsx') && !file.includes('.test.'))
  for (const file of files) {
    const full = path.join(repoRoot, file)
    const { out, count, unread } = convert(fs.readFileSync(full, 'utf8'))
    console.log(`${file}: ${count}${unread.length ? ` (unread: ${unread.join(' | ')})` : ''}`)
    if (write && out !== fs.readFileSync(full, 'utf8')) fs.writeFileSync(full, out)
  }
}
