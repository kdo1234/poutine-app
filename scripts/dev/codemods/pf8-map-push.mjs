#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * PF8: a site that sets a key to a new list spread from the old one plus the new value copies the list on every add (quadratic).
 * Rewrites each site to `pushToMapList(map, k, x)` (src/domain/mapList.ts: get + push) and adds
 * the import. Dry run by default; pass --write to apply.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')
// MAP.set(KEY, [...MAP get(KEY) ?? [], VALUE]), with or without parentheses around the `??`.
const site = /\b([\w.]+)\.set\(([^,\n]+), \[\.\.\.\(?\1\.get\(\2\) \?\? \[\]\)?, ([^\n]+?)\]\)/gu
const owner = 'src/domain/mapList.ts'
const files = splitLines(execFileSync(gitBin, ['grep', '-lP', String.raw`\.set\(([^,]+), \[\.\.\.\(?[\w.]+\.get\(\1\)`, '--', 'src', 'electron', 'scripts', 'tests'], { cwd: repoRoot, encoding: 'utf8' })
  ).filter((file) => file && /\.(?:ts|tsx|mjs)$/u.test(file) && !file.includes('codemods/'))
for (const file of files) {
  const full = path.join(repoRoot, file)
  const before = fs.readFileSync(full, 'utf8')
  let count = 0
  let after = before.replace(site, (_match, map, key, value) => {
    count += 1
    return `pushToMapList(${map}, ${key}, ${value})`
  })
  if (count === 0) { console.log(`${file}: 0 (by hand)`); continue }
  if (!/\bpushToMapList\b[^\n]*from/u.test(before)) {
    let spec = path.relative(path.dirname(file), owner.replace(/\.ts$/u, '')).split(path.sep).join('/')
    if (!spec.startsWith('.')) spec = `./${spec}`
    if (file.endsWith('.mjs')) spec += '.ts'
    const importLine = `import { pushToMapList } from '${spec}'\n`
    const lastImport = [...after.matchAll(/^import\b[\s\S]*?\bfrom\s+['"][^'"]+['"];?\n/gmu)].at(-1)
    after = lastImport ? after.slice(0, lastImport.index + lastImport[0].length) + importLine + after.slice(lastImport.index + lastImport[0].length) : importLine + after
  }
  console.log(`${file}: ${count}`)
  if (write) fs.writeFileSync(full, after)
}
