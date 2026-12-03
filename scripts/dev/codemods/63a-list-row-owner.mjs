#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 63a (R15e): a hand-built DockListItem literal becomes a `listRowItem(...)` call, the one
 * list-row owner in src/domain/dockItem.tsx.
 *
 *   return {                                  return listRowItem({
 *     id: row.id,                               id: row.id,
 *     title: ...,                               title: ...,
 *     meta: ...,                  ->            metaItems: ...,
 *     metaItems: ...,                           selectedId: deps.selectedObjectIds.x,
 *     selected: row.id === (deps.selectedObjectIds.x ?? ''),
 *     onClick: () => open(row.id),              open: open,
 *     onOpenWithMode: (mode) => open(row.id, mode),
 *     ...overrides,                           }, overrides)
 *   }
 *
 * The `meta` text twin is dropped when the literal also sets `metaItems` (A8: one meta builder per
 * row). A literal whose opener is not `return {` / `=> ({`, or that sits in a generated
 * kind block, is left alone and listed. Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/63a-list-row-owner.mjs <file>...
 *   node scripts/dev/codemods/63a-list-row-owner.mjs --write <file>...
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** `text.replace(/[\s,]*$/u, '')`: the trailing run of whitespace and commas goes. */
function trimEndSpaceAndCommas(text) {
  let end = text.length
  while (end > 0 && (text[end - 1] === ',' || /\s/u.test(text[end - 1]))) end--
  return text.slice(0, end)
}

const ownerFile = 'src/domain/dockItem.tsx'

const onClickLine = /^(\s*)onClick: \(\) => ([\w.]+)\(([\w.]+)\),$/u
const keyLine = /^(\s*)([\w]+)\??:/u

function indentOf(line) {
  return /^\s*/u.exec(line)[0].length
}

const kindMark = '<kind' + ':'
const generatedBegin = new RegExp(kindMark + '[\\w-]+:begin', 'u')
const generatedEnd = new RegExp(kindMark + '[\\w-]+:end', 'u')
const generatedBlockReason = 'generated ' + '<kind' + ':NAME> block'

/** Index ranges of generated kind blocks. */
function generatedRanges(lines) {
  const ranges = []
  let start = -1
  lines.forEach((line, index) => {
    if (generatedBegin.test(line)) start = index
    else if (generatedEnd.test(line) && start >= 0) {
      ranges.push([start, index])
      start = -1
    }
  })
  return ranges
}

/** The end index (inclusive) of the property starting at `index`, at key indent `indent`. */
function propertyEnd(lines, index, indent, closeIndex) {
  let end = index
  const continues = (line) => indentOf(line) > indent || (indentOf(line) === indent && /^\s*[\])}]/u.test(line))
  while (end + 1 < closeIndex && continues(lines[end + 1])) end += 1
  return end
}

/**
 * @param {string} source
 * @returns {{ source: string, rewritten: number, skipped: Array<{ line: number, reason: string }> }}
 */
export function rewriteListRows(source) {
  const lines = splitLines(source)
  const skipped = []
  let rewritten = 0
  for (let index = 0, step = 1; index < lines.length; index += step, step = 1) {
    const click = onClickLine.exec(lines[index])
    if (!click) continue
    const [, keyIndentText, open, id] = click
    const keyIndent = keyIndentText.length
    const modeLine = lines[index + 1] ?? ''
    if (modeLine.trim() !== `onOpenWithMode: (mode) => ${open}(${id}, mode),`) {
      skipped.push({ line: index + 1, reason: 'onOpenWithMode is not the same opener' })
      continue
    }
    if (generatedRanges(lines).some(([start, end]) => index > start && index < end)) {
      skipped.push({ line: index + 1, reason: generatedBlockReason })
      continue
    }
    let opener = index - 1
    while (opener >= 0 && !(indentOf(lines[opener]) < keyIndent && /\{$/u.test(lines[opener]))) opener -= 1
    let close = index + 2
    let overrides = ''
    if (/^\s*\.\.\.(\w+),$/u.test(lines[close] ?? '')) {
      overrides = /^\s*\.\.\.(\w+),$/u.exec(lines[close])[1]
      close += 1
    }
    const closer = lines[close] ?? ''
    if (opener < 0 || !/^\s*\}/u.test(closer) || indentOf(closer) >= keyIndent) {
      skipped.push({ line: index + 1, reason: 'no literal around onClick' })
      continue
    }
    const openerLine = lines[opener]
    let nextOpener
    if (/return \{$/u.test(openerLine)) nextOpener = openerLine.replace(/return \{$/u, 'return listRowItem({')
    else if (/=> \(\{$/u.test(openerLine)) nextOpener = openerLine.replace(/=> \(\{$/u, '=> listRowItem({')
    else {
      skipped.push({ line: index + 1, reason: `opener ${openerLine.trim()}` })
      continue
    }
    const trailing = closer.trim().slice(1)
    const nextCloser = /=> \(\{$/u.test(openerLine)
      ? `${' '.repeat(indentOf(closer))}}${overrides ? `, ${overrides}` : ''}${trailing}`
      : `${' '.repeat(indentOf(closer))}}${overrides ? `, ${overrides}` : ''})${trailing}`
    const body = lines.slice(opener + 1, index)
    const keys = body.map((line) => (indentOf(line) === keyIndent ? keyLine.exec(line)?.[2] : undefined))
    const hasMetaItems = keys.includes('metaItems')
    const nextBody = []
    for (let at = 0, atStep = 1; at < body.length; at += atStep, atStep = 1) {
      const line = body[at]
      if (keys[at] === 'meta' && hasMetaItems) {
        atStep += propertyEnd(body, at, keyIndent, body.length) - at
        continue
      }
      const selected = /^(\s*)selected: ([\w.]+) === \(([\w.]+) \?\? ''\),$/u.exec(line)
      if (selected && selected[2] === id) {
        nextBody.push(`${selected[1]}selectedId: ${selected[3]},`)
        continue
      }
      nextBody.push(line)
    }
    const replacement = [nextOpener, ...nextBody, `${keyIndentText}open: ${open},`, nextCloser]
    lines.splice(opener, close - opener + 1, ...replacement)
    step += opener + replacement.length - index - 1
    rewritten += 1
  }
  return { source: lines.join('\n'), rewritten, skipped }
}

/** Adds `listRowItem` to the file's dockItem import, or a new import after the last one. */
export function ensureOwnerImport(source, rel) {
  if (rel === ownerFile || /\blistRowItem\b[^(]*\bfrom '[./]*(?:domain\/)?dockItem'/u.test(source)) return source
  const existing = /import \{([^}]*)\} from '((?:\.\.?\/)+(?:domain\/)?dockItem)'/u.exec(source)
  if (existing) return source.replace(existing[0], `import {${trimEndSpaceAndCommas(existing[1])}, listRowItem } from '${existing[2]}'`)
  const target = path.relative(path.dirname(rel), ownerFile.replace(/\.tsx$/u, '')).split(path.sep).join('/').replace(/^(?!\.)/u, './')
  const lines = splitLines(source)
  let last = -1
  lines.forEach((line, index) => { if (/^import .* from '/u.test(line)) last = index })
  lines.splice(last + 1, 0, `import { listRowItem } from '${target}'`)
  return lines.join('\n')
}

function main(argv) {
  const write = argv.includes('--write')
  const files = argv.filter((arg) => !arg.startsWith('--'))
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  for (const rel of files) {
    const file = path.join(repoRoot, rel)
    const before = fs.readFileSync(file, 'utf8')
    const result = rewriteListRows(before)
    const after = result.rewritten > 0 ? ensureOwnerImport(result.source, rel) : before
    console.log(`${rel}: ${result.rewritten} rewritten${result.skipped.length ? `, skipped ${result.skipped.map((s) => `${s.line} (${s.reason})`).join('; ')}` : ''}`)
    if (write && after !== before) fs.writeFileSync(file, after)
  }
  if (!write) console.log('dry run: pass --write to apply')
}

if (import.meta.main) main(process.argv.slice(2))
