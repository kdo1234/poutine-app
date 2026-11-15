#!/usr/bin/env node
/**
 * Builds `src/learn/pack/learnSpoken.generated.json` (Learn listening mode, slice A;
 * docs/learn/listening-mode-design.md) from the committed Learn pack and the per-equation spoken
 * overrides in `packs/ai/content/spoken.toml`: every concept's spoken Read sections and every
 * audible card side, as sentences with math in words, plus a sourceHash per unit.
 *
 * Runs right after `learn:pack:build`. `--check` (part of `npm run generated:check`) fails when the
 * committed file is stale. Imports the build-time script modules directly (Node type stripping), so
 * the normaliser and math-to-words never reach the app bundle.
 */
import fs from 'node:fs'
import { writeIfChanged } from './lib/writeIfChanged.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { buildLearnSpoken, learnSpokenFileText, parseSpokenOverrides } from '../src/learn/listening/spokenScript.ts'
import { packPaths } from './lib/learn-pack-paths.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packPath = path.join(repoRoot, 'src/learn/pack/learnPack.generated.json')
const overridesPath = path.join(packPaths().content, 'spoken.toml')
const outputPath = path.join(repoRoot, 'src/learn/pack/learnSpoken.generated.json')
const relative = (file) => path.relative(repoRoot, file)

function main() {
  const checkOnly = process.argv.includes('--check')
  const pack = JSON.parse(fs.readFileSync(packPath, 'utf8'))
  const { overrides, issues } = fs.existsSync(overridesPath)
    ? parseSpokenOverrides(parseToml(fs.readFileSync(overridesPath, 'utf8')))
    : { overrides: new Map(), issues: [] }

  const build = buildLearnSpoken(pack, overrides)
  for (const key of overrides.keys()) {
    if (!build.usedOverrides.has(key)) issues.push(`spoken.toml: no page uses \`${key}\` (stale override?)`)
  }
  if (issues.length > 0) {
    console.error(`[learn-spoken-build] ${issues.length} error(s):`)
    for (const issue of issues) console.error(`  - ${issue}`)
    process.exit(1)
  }

  const text = learnSpokenFileText(build.file)
  if (checkOnly) {
    const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : ''
    if (existing !== text) {
      console.error(`[learn-spoken-build] ${relative(outputPath)} is out of date. Run npm run learn:spoken:build.`)
      process.exit(1)
    }
    console.log(`[learn-spoken-build] ${relative(outputPath)} is up to date.`)
    return
  }

  writeIfChanged(outputPath, text)
  const skippedCards = Object.entries(build.skippedCards).map(([type, count]) => `${type} ${count}`).join(', ')
  console.log(
    `[learn-spoken-build] wrote ${relative(outputPath)}: ${build.sectionUnits} section units, ${build.cardUnits} card units` +
      ` (${pack.concepts.length - build.skippedConcepts.length} concepts, ${build.skippedConcepts.length} skipped${build.skippedConcepts.length ? `: ${build.skippedConcepts.join(', ')}` : ''};` +
      ` card sides not read: ${skippedCards || 'none'}), ${overrides.size} spoken override(s).`,
  )
}

main()
