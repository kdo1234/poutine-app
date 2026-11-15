#!/usr/bin/env node
/**
 * X15: one kebab-case style for PoutineNativeLogger(category:).
 * Dry run by default; pass --write to apply under ios/, mac/ and swift/.
 * Skips generated Swift, build trees and vendored bundles (scripts/lib/scanExcludes.mjs).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { walkRepoFiles } from '../../lib/scanExcludes.mjs'
import { rewriteNativeLogCategories } from '../../lib/logCategoryStyle.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const write = process.argv.includes('--write')

function main() {
  let changed = 0
  for (const file of walkRepoFiles(repoRoot, ['ios', 'mac', 'swift'], { extensions: new Set(['.swift']) })) {
    if (file.rel.includes('.generated.')) continue
    const source = fs.readFileSync(file.path, 'utf8')
    const next = rewriteNativeLogCategories(source)
    if (next === source) continue
    changed += 1
    console.log(`${write ? 'wrote' : 'would write'} ${file.rel}`)
    if (write) fs.writeFileSync(file.path, next)
  }
  console.log(`${changed} file${changed === 1 ? '' : 's'}`)
}

if (import.meta.main) main()
