#!/usr/bin/env node
/**
 * Item 80b (B6): the object picker's keys fold into the one combobox keyboard owner,
 * src/components/comboboxKeys.ts. Every `useObjectPickerKeys({ query: Q, ...picker, ... })`
 * becomes `useComboboxKeys({ items: picker.results, open: Q !== null, search: { query: Q,
 * ...picker }, ... })`, the `./objectPicker` import loses the keys, and a list's
 * `highlightedIndex={k.highlightedIndex} onHighlight={k.setHighlightedIndex}` pair becomes
 * `combobox={k.listbox}` (ids for aria-activedescendant). Dry run by default; --write applies.
 *
 *   node scripts/dev/codemods/80b-combobox-owner.mjs
 *   node scripts/dev/codemods/80b-combobox-owner.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

const pickerCall = /useObjectPickerKeys\(\{(\s*)query(?::\s*([^,\n]+))?,\s*\.\.\.(\w+),/gu
const highlightPair = /highlightedIndex=\{(\w+)\.highlightedIndex\}(\s*)onHighlight=\{\1\.setHighlightedIndex\}/gu
const pickerImport = /import \{([^}]*)\} from '\.\/objectPicker'\n/u

/** @param {string} text */
export function rewriteComboboxOwner(text) {
  let next = text.replace(pickerCall, (_all, space, query, picker) => {
    const q = query ? query.trim() : 'query'
    const open = /^[\w.]+$/u.test(q) ? `${q} !== null` : `(${q}) !== null`
    const queryField = q === 'query' ? 'query' : `query: ${q}`
    return `useComboboxKeys({${space}items: ${picker}.results,${space}open: ${open},${space}search: { ${queryField}, ...${picker} },`
  })
  next = next.replace(highlightPair, (_all, keys) => `combobox={${keys}.listbox}`)
  if (next === text) return text
  next = next.replace(pickerImport, (_all, names) => {
    const kept = names.split(',').map((name) => name.trim()).filter((name) => name && name !== 'useObjectPickerKeys' && name !== 'type ObjectPickerKeys')
    const owner = names.includes('type ObjectPickerKeys') ? 'useComboboxKeys, type ComboboxKeys' : 'useComboboxKeys'
    const pickerLine = kept.length > 0 ? `import { ${kept.join(', ')} } from './objectPicker'\n` : ''
    return /useObjectPickerKeys/u.test(names) ? `import { ${owner} } from './comboboxKeys'\n${pickerLine}` : _all
  })
  return next.replace(/\bObjectPickerKeys\b/gu, 'ComboboxKeys')
}

const files = ['src/components/MarkdownBodyEditor.tsx', 'src/components/objectPicker.test.tsx']

if (import.meta.main) {
  const write = process.argv.includes('--write')
  for (const rel of files) {
    const file = path.join(repoRoot, rel)
    const before = fs.readFileSync(file, 'utf8')
    const after = rewriteComboboxOwner(before)
    if (after === before) continue
    const calls = (before.match(pickerCall) ?? []).length
    const lists = (before.match(highlightPair) ?? []).length
    console.log(`${write ? 'rewrote' : 'would rewrite'} ${rel} (${calls} key hooks, ${lists} lists)`)
    if (write) fs.writeFileSync(file, after)
  }
}
