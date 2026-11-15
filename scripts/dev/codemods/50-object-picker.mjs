#!/usr/bin/env node
/**
 * Item 50 (R9b, N10): every object picker takes its result size by name from
 * src/domain/objectPickerSizes.ts and runs its search through useObjectPickerSearch
 * (src/components/objectPicker.ts). A raw limit constant is deleted and each use becomes
 * `objectPickerSizes.<name>`; a useDebouncedObjectReferenceSearch(search, query, <limit>) call
 * becomes useObjectPickerSearch(search, query, '<name>').results. Dry run by default (prints
 * the files it would change); pass --write to apply.
 *
 *   node scripts/dev/codemods/50-object-picker.mjs
 *   node scripts/dev/codemods/50-object-picker.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const sizesModule = 'src/domain/objectPickerSizes'
const pickerModule = 'src/components/objectPicker'

/** Raw limit constant -> its named size. */
export const limitSizes = {
  referencePickerOptionLimit: 'referencePicker',
  chatContextOptionLimit: 'chatContext',
  objectLinkSearchResultLimit: 'objectLink',
  commandPaletteObjectResultLimit: 'palette',
  commandPaletteRecentResultLimit: 'paletteRecent',
  commandPaletteSemanticResultLimit: 'paletteSemantic',
  commandPaletteHistoryResultLimit: 'paletteHistory',
  defaultTitleLookupLimit: 'titleLookup',
  clipPeopleSearchLimit: 'clipPeople',
}

/** A literal size passed to the old hook -> its named size. */
const literalSizes = { 60: 'toolbarObjectLink' }

function importPath(file, target, sample) {
  let rel = path.relative(path.dirname(file), target).split(path.sep).join('/')
  if (!rel.startsWith('.')) rel = `./${rel}`
  return /from '[^']+\.ts'/u.test(sample) && !/from '\.{1,2}\/[^']+(?<!\.ts)'/u.test(sample) ? `${rel}.ts` : rel
}

function addImport(text, line) {
  const imports = [...text.matchAll(/^import [^\n]*\n/gmu)]
  const last = imports.at(-1)
  if (!last) return `${line}\n${text}`
  const at = last.index + last[0].length
  return `${text.slice(0, at)}${line}\n${text.slice(at)}`
}

/** The rewritten text of one file (unchanged when nothing applies). */
export function rewriteObjectPickerFile(file, text) {
  let next = text
  for (const [name, size] of Object.entries(limitSizes)) {
    // The constant's one-line doc comment goes with it.
    const definition = new RegExp(`^(?:[ \\t]*/\\*\\*[^\\n]*\\*/\\n)?(?:export )?const ${name} = \\d+\\n`, 'mu')
    next = next.replace(definition, '')
    // An import of the deleted constant: drop the name (and the import when it was the only one).
    next = next.replace(new RegExp(`^import \\{ ${name} \\} from '[^']+'\\n`, 'mu'), '')
    next = next.replace(new RegExp(`(import (?:type )?\\{[^}]*?)(?:, ${name}\\b|\\b${name}, )`, 'u'), '$1')
    if (new RegExp(`\\b${name}\\b`, 'u').test(next)) {
      next = next.replace(new RegExp(`\\b${name}\\b`, 'gu'), `objectPickerSizes.${size}`)
    }
  }
  let usesPicker = false
  next = next.replace(/\buseDebouncedObjectReferenceSearch\(([^()]*?),\s*([\w.]+),?\s*\)/gu, (_, head, limit) => {
    const size = String(limit).startsWith('objectPickerSizes.') ? String(limit).slice('objectPickerSizes.'.length) : literalSizes[limit]
    if (!size) throw new Error(`${file}: no named size for useDebouncedObjectReferenceSearch limit ${limit}`)
    usesPicker = true
    return `useObjectPickerSearch(${head.replace(/(?<!\s)\s*\n\s*/gu, ' ').trim()}, '${size}').results`
  })
  if (usesPicker) {
    next = next.replace(/^import \{ useDebouncedObjectReferenceSearch \} from '[^']+'\n/mu, '')
    next = next.replace(/(import \{[^}]*?)(?:, useDebouncedObjectReferenceSearch\b|\buseDebouncedObjectReferenceSearch, )/u, '$1')
    if (!/\buseObjectPickerSearch\b[^\n]*from/u.test(next)) {
      next = addImport(next, `import { useObjectPickerSearch } from '${importPath(file, pickerModule, text)}'`)
    }
  }
  const stillUsesSizes = /\bobjectPickerSizes\.\w+/u.test(next)
  if (stillUsesSizes && !/import \{[^}]*\bobjectPickerSizes\b[^}]*\} from/u.test(next) && file !== `${sizesModule}.ts`) {
    next = addImport(next, `import { objectPickerSizes } from '${importPath(file, sizesModule, text)}'`)
  }
  return next
}

const roots = ['src', 'electron']
// The old hook's definition is removed by hand (it moves into the picker owner).
const skip = new Set(['src/domain/objectPickerSizes.ts', 'src/components/objectPicker.ts', 'src/components/markdownObjectLinkSearch.ts',
  // Its census case names a raw limit as data.
  'src/tests/principleRatchets.test.ts',
])

function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') yield* sourceFiles(rel)
    } else if (/\.(?:ts|tsx)$/u.test(entry.name) && !skip.has(rel)) {
      yield rel
    }
  }
}

if (import.meta.main) {
  const write = process.argv.includes('--write')
  const pattern = new RegExp(`\\b(?:${Object.keys(limitSizes).join('|')}|useDebouncedObjectReferenceSearch)\\b`, 'u')
  const changed = []
  for (const root of roots) {
    for (const rel of sourceFiles(root)) {
      const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
      if (!pattern.test(text)) continue
      const next = rewriteObjectPickerFile(rel, text)
      if (next === text) continue
      changed.push(rel)
      if (write) fs.writeFileSync(path.join(repoRoot, rel), next)
    }
  }
  process.stdout.write(`${write ? 'rewrote' : 'would rewrite'} ${changed.length} files\n${changed.join('\n')}\n`)
}
