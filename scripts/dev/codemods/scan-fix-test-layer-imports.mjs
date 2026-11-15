#!/usr/bin/env node
/**
 * SCAN-FIX: move tests that import a higher layer up to the layer that owns
 * the contract, and rewrite their imports. Dry run by default. `--write` moves
 * the files. Production modules stay where they are.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const write = process.argv.includes('--write')

const mirrorTests = [
  'mirrorJiraEngine.test.ts',
  'mirrorEngineSafety.test.ts',
  'mirrorEngine.test.ts',
  'mirrorEngine.prop.test.ts',
]

function rewriteMirror(text) {
  return text
    .replace(/from '\.\/([^']+)'/g, "from '../../domain/trackerMirror/$1'")
    .replace(/from '\.\.\/(?!\.\.)([^']+)'/g, "from '../../domain/$1'")
    .replace(/from '\.\.\/\.\.\/services\/trackerMirror\/([^']+)'/g, "from './$1'")
}

function rewriteIosKeyCommands(text) {
  return text
    .replace("from '../app/commandDefinitions'", "from './commandDefinitions'")
    .replace("from './iosKeyCommands'", "from '../platform/iosKeyCommands'")
}

const jobs = [
  ...mirrorTests.map((name) => ({
    from: `src/domain/trackerMirror/${name}`,
    to: `src/services/trackerMirror/${name}`,
    rewrite: rewriteMirror,
  })),
  {
    from: 'src/platform/iosKeyCommands.test.ts',
    to: 'src/app/iosKeyCommands.test.ts',
    rewrite: rewriteIosKeyCommands,
  },
]

const mutationPath = 'scripts/mutation/modules.mjs'
let problems = 0
for (const job of jobs) {
  const source = join(root, job.from)
  if (!existsSync(source)) {
    console.log(`missing ${job.from}`)
    problems += 1
    continue
  }
  const next = job.rewrite(readFileSync(source, 'utf8'))
  const specs = [...next.matchAll(/from '(\.[^']+)'/g)].map((match) => match[1])
  const bad = specs.filter((spec) => spec.includes('/app/') || spec.includes('/services/') || spec.includes('/components/') || spec.includes('/platform/') && job.to.startsWith('src/platform/'))
  console.log(`${write ? 'write' : 'dry'} ${job.from} -> ${job.to}`)
  for (const spec of specs) console.log(`  ${spec}`)
  if (bad.length > 0) {
    console.log(`  BAD ${bad.join(', ')}`)
    problems += 1
  }
  if (next.includes('__dirname') || next.includes('import.meta')) console.log('  note: path anchor')
  if (!write) continue
  if (existsSync(join(root, job.to))) {
    console.log(`  BAD destination exists: ${job.to}`)
    problems += 1
    continue
  }
  writeFileSync(join(root, job.to), next)
  unlinkSync(source)
}

if (write) {
  const modules = readFileSync(join(root, mutationPath), 'utf8')
    .replace('src/domain/trackerMirror/mirrorEngine.test.ts', 'src/services/trackerMirror/mirrorEngine.test.ts')
  writeFileSync(join(root, mutationPath), modules)
  console.log(`updated ${mutationPath}`)
}

if (problems > 0) process.exitCode = 1
