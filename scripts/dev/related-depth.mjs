#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// How many test files the commit gate's bounded related selection picks at each import depth,
// over the change sets of recent commits (scripts/lib/relatedSelection.mjs picks the depth from
// this). One line per commit and a total; the import graph is the current checkout's.
//
//   node scripts/dev/related-depth.mjs [--commits 30] [--depths 1,2,3]
import { execFileSync } from 'node:child_process'
import { gitBin } from '../lib/gitBin.mjs'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { selectedCountsByDepth, vitestImportGraph } from '../lib/relatedSelection.mjs'

const root = resolve(import.meta.dirname, '../..')

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

const commits = Number(option('--commits', '30'))
const depths = [...option('--depths', '1,2,3').split(',').map(Number), Infinity]
const git = (args) => execFileSync(gitBin, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const { createVitest } = await import('vitest/node')
const ctx = await createVitest('test', { watch: false, run: true, passWithNoTests: true })
let graph
try {
  graph = await vitestImportGraph(ctx, root)
} finally {
  await ctx.close()
}
const totals = Object.fromEntries(depths.map((depth) => [String(depth), 0]))
console.log(`suite ${graph.tests.length} test files; depths ${depths.join(', ')}`)
for (const line of splitLines(git(['log', `-${commits}`, '--no-merges', '--format=%h %s'])).filter(Boolean)) {
  const hash = line.split(' ')[0]
  const changed = splitLines(git(['diff', '--name-only', '--no-renames', `${hash}^`, hash])).filter((file) => file && existsSync(join(root, file)))
  const counts = selectedCountsByDepth(graph, changed, depths)
  for (const depth of Object.keys(totals)) totals[depth] += counts[depth]
  console.log(`${depths.map((depth) => String(counts[String(depth)]).padStart(5)).join(' ')}  ${changed.length} files  ${line.slice(0, 70)}`)
}
console.log(`${depths.map((depth) => String(totals[String(depth)]).padStart(5)).join(' ')}  total`)
