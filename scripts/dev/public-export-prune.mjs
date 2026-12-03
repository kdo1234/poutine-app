#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/public-export-prune.mjs <export-dir>: what new-public-repo.sh changes in the exported tree besides
// deleting config/public-export.json's paths. No Apple team id is committed (scripts/lib/signingTeam.mjs), so nothing here
// rewrites one; scripts/check-public-export.mjs still refuses an export that holds one. Its excludes are only safety nets
// now, so the exclude-driven steps below do nothing on today's tree.
//   - a path that was excluded leaves config/*.json (an object key, a string in a list, or a rule whose `paths` all
//     named excluded files), so the export's configs name no file it does not have;
//   - a docs index line `- [title](path): ...` whose path was excluded leaves docs/README.md.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix, relative, resolve, sep } from 'node:path'
import { replaceTail } from '../lib/textTails.mjs'

/** An index list with the entries that link into an excluded path removed. `from` is the index file's folder, repo-relative. */
export function dropIndexLines(text, excludes, from = 'docs') {
  const gone = (target) => {
    const path = posix.resolve('/r', from, replaceTail(target, /#/u)).slice(3)
    return excludes.some((x) => path === x || path.startsWith(`${x}/`))
  }
  return splitLines(text
    )
    .filter((line) => {
      const link = /^- \[[^\]]+\]\(([^)\s]+)\)/u.exec(line)
      return !(link && gone(link[1]))
    })
    .join('\n')
}

const underExcluded = (path, excludes) => typeof path === 'string' && excludes.some((x) => path === x || path.startsWith(`${x}/`))

/** `value` without the excluded paths; a list element that is an object whose non-empty `paths` list empties is dropped. */
export function dropExcludedPaths(value, excludes) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !underExcluded(item, excludes))
      .map((item) => dropExcludedPaths(item, excludes))
      .filter((item, index) => !(item && typeof item === 'object' && Array.isArray(item.paths) && item.paths.length === 0 && value[index].paths?.length > 0))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !underExcluded(key, excludes)).map(([key, item]) => [key, dropExcludedPaths(item, excludes)]))
  }
  return value
}

/** Applies these changes under `root`; returns the repo-relative files it rewrote. */
export function pruneExport(root, excludes) {
  const changed = []
  const rewrite = (path, fn) => {
    const before = readFileSync(path, 'utf8')
    const after = fn(before)
    if (after === before) return
    writeFileSync(path, after)
    const rel = relative(root, path).split(sep).join('/')
    if (!changed.includes(rel)) changed.push(rel)
  }
  const configDir = join(root, 'config')
  if (existsSync(configDir)) {
    for (const name of readdirSync(configDir).filter((n) => n.endsWith('.json') && n !== 'public-export.json')) {
      rewrite(join(configDir, name), (text) => {
        const next = JSON.stringify(dropExcludedPaths(JSON.parse(text), excludes), null, 2) + '\n'
        return next === JSON.stringify(JSON.parse(text), null, 2) + '\n' ? text : next
      })
    }
  }
  const index = join(root, 'docs/README.md')
  if (existsSync(index)) rewrite(index, (text) => dropIndexLines(text, excludes))
  return changed
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? '')
  const { excludes } = JSON.parse(readFileSync(join(root, 'config/public-export.json'), 'utf8'))
  const changed = pruneExport(root, excludes)
  console.log(`public-export-prune: rewrote ${changed.length} files${changed.length ? `: ${changed.join(', ')}` : ''}`)
}
