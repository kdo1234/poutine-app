#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/union-conflicts.mjs FILE... - resolves merge conflicts in append-only lists by keeping both sides.
// For each conflict hunk: if both sides are lines of quoted ids (a list of names), the result is the union of the
// ids in order (ours first); otherwise the result is ours followed by theirs. Use it only for files where every
// conflict is two items appending entries to the same list (concernOwners.test.ts tables, allowlists).
import { readFileSync, writeFileSync } from 'node:fs'

const hunk = /<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n/gs
const ids = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1])

function resolveHunk(ours, theirs) {
  const onlyIds = splitLines((ours + theirs)).filter((l) => l.trim()).every((l) => /^\s*(?:'[^']+',\s*)+$/.test(l))
  if (!onlyIds) return ours + theirs
  const indent = /^\s*/.exec(ours)[0]
  const merged = [...new Set([...ids(ours), ...ids(theirs)])]
  const lines = []
  let cur = indent
  for (const name of merged) {
    const piece = `'${name}', `
    if (cur.length + piece.length > 118 && cur.trim()) { lines.push(cur.trimEnd()); cur = indent }
    cur += piece
  }
  if (cur.trim()) lines.push(cur.trimEnd())
  return `${lines.join('\n')}\n`
}

/** The text with every conflict hunk resolved, and how many there were. */
export function unionConflicts(text) {
  let count = 0
  const result = text.replace(hunk, (_m, ours, theirs) => { count += 1; return resolveHunk(ours, theirs) })
  return { result, count }
}

function main() {
  for (const f of process.argv.slice(2)) {
    const { result, count } = unionConflicts(readFileSync(f, 'utf8'))
    writeFileSync(f, result)
    console.log(`${f}: ${count} hunks resolved`)
  }
}
if (import.meta.main) main()
