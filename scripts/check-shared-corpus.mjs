#!/usr/bin/env node
// RULE-1 / L4: every shared cases corpus under shared/contracts is run by a TypeScript
// test and a Swift test. A case filtered out on one side fails. A `platforms` tag
// (`mac`/`ts` or `ios`/`swift`) is the only allowed reason a side does not run a case.
// Win32 is not a side (item 105).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tsTokens = new Set(['mac', 'ts', 'electron'])
const swiftTokens = new Set(['ios', 'swift'])
const skipDirs = new Set(['node_modules', '.build', 'DerivedData', '.venv'])

/** @param {string} source @param {string} rel path under shared/contracts */
export function mentionsCorpus(source, rel) {
  const full = `shared/contracts/${rel}`
  if (source.includes(full)) return true
  const base = path.posix.basename(rel)
  const dir = path.posix.dirname(rel)
  if (dir === '.') return source.includes(`shared/contracts/${base}`)
  // Tests often append `fixtures/name.json` onto a shared/contracts root, or name the
  // folder and the file apart (`shared/contracts/person` + `email-normalization.json`).
  if (source.includes(`${dir}/${base}`)) return true
  return source.includes(base) && source.includes(`shared/contracts/${dir}`)
}

function isTest(file) {
  return /\.test\.(?:ts|tsx|mjs)$/u.test(file) || /Tests\.swift$/u.test(file)
}

function sideOf(file) {
  return file.endsWith('.swift') ? 'swift' : 'ts'
}

/** Sides that must run this case. `platforms` absent means both. */
function requiredSides(platforms) {
  if (platforms === undefined) return ['ts', 'swift']
  if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((token) => typeof token !== 'string')) {
    return { error: 'platforms must be a non-empty list of mac/ts or ios/swift' }
  }
  const sides = new Set()
  for (const token of platforms) {
    if (tsTokens.has(token)) sides.add('ts')
    else if (swiftTokens.has(token)) sides.add('swift')
    else return { error: `unknown platform ${JSON.stringify(token)} (win32 is item 105)` }
  }
  return [...sides]
}

/** A test that only names the corpus file does not run its cases: it must also name the case array's key (SEC-R8). */
function namesCaseArray(source, key) {
  return new RegExp(`(?<![\\w$/-])${key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w$])(?!\\.json)`, 'u').test(source)
}

/** A loop over the corpus right where it is loaded, as `for c in try contract("dir/file.json", ...)` does. */
function iteratesLoadedCorpus(source, rel) {
  const base = path.posix.basename(rel).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`\\bfor\\b[^\\n]*\\bin\\b[^\\n]*${base}|${base}[^\\n]*\\.(?:forEach|map|filter|flatMap)\\(`, 'u').test(source)
}

function usesPlatformFilter(source) {
  return source.includes('platforms') && /\.filter\b/u.test(source)
}

/** A quoted case name next to `!=` / `where` / `continue` / `.skip` is that case being dropped. */
function skipsName(source, name) {
  for (const quoted of [`'${name}'`, `"${name}"`]) {
    let from = 0
    while (from < source.length) {
      const at = source.indexOf(quoted, from)
      if (at < 0) break
      const window = source.slice(Math.max(0, at - 80), at + quoted.length + 40)
      if (/!=/u.test(window) || /\bwhere\b/u.test(window) || /\bcontinue\b/u.test(window) || /\.skip\b/u.test(window)) return true
      from = at + quoted.length
    }
  }
  return false
}

function caseArrays(text, file) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { error: `${file} is not JSON` }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { arrays: [] }
  const arrays = []
  for (const [key, value] of Object.entries(data)) {
    if (!/cases$/iu.test(key) || !Array.isArray(value) || value.length === 0) continue
    // Only name-keyed corpora. Arrays keyed by path, query or bytes stay with their own tests.
    const named = value.every((item) => item && typeof item === 'object' && typeof item.name === 'string' && item.name.length > 0)
    if (!named) continue
    arrays.push({ key, cases: value })
  }
  return { arrays }
}

/**
 * @param {Record<string, string>} files repo-relative posix paths to text
 * @returns {string[]}
 */
export function sharedCorpusProblems(files) {
  const problems = []
  const tests = Object.entries(files).filter(([file]) => isTest(file))
  // The tests that name a corpus are the same for every case in it: find them once per corpus and side.
  const mentioning = new Map()
  const testsMentioning = (rel, side) => {
    const key = `${side}:${rel}`
    if (!mentioning.has(key)) mentioning.set(key, tests.filter(([testFile, source]) => sideOf(testFile) === side && mentionsCorpus(source, rel)))
    return mentioning.get(key)
  }
  for (const [file, text] of Object.entries(files)) {
    if (!file.startsWith('shared/contracts/') || file.startsWith('shared/contracts/native/') || !file.endsWith('.json')) continue
    const parsed = caseArrays(text, file)
    if (parsed.error) {
      problems.push(parsed.error)
      continue
    }
    const rel = file.slice('shared/contracts/'.length)
    for (const { key, cases } of parsed.arrays) {
      for (const item of cases) {
        const sides = requiredSides(item.platforms)
        if (sides.error) {
          problems.push(`${file} ${key} case ${JSON.stringify(item.name)}: ${sides.error}`)
          continue
        }
        for (const side of sides) {
          const runners = testsMentioning(rel, side).filter(([, source]) => (namesCaseArray(source, key) || iteratesLoadedCorpus(source, rel)) && !skipsName(source, item.name))
          const runs = runners.some(([, source]) => {
            if (!usesPlatformFilter(source) || item.platforms === undefined) return true
            return requiredSides(item.platforms).includes?.(side)
          })
          if (!runs) {
            const who = side === 'ts' ? 'TypeScript' : 'Swift'
            problems.push(`${file} case ${JSON.stringify(item.name)} is not run by a ${who} test`)
          }
        }
      }
    }
  }
  return problems
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile() && (isTest(entry.name) || (entry.name.endsWith('.json') && full.includes(`${path.sep}shared${path.sep}contracts${path.sep}`)))) {
      out.push(full)
    }
  }
}

/** Corpus JSON and test files of this repo. */
export function repoCorpusFiles(root = repoRoot) {
  const found = []
  walk(root, found)
  const files = {}
  for (const full of found) {
    const rel = path.relative(root, full).split(path.sep).join('/')
    if (!rel.startsWith('shared/contracts/') && !isTest(rel)) continue
    if (rel.startsWith('shared/contracts/') && !rel.endsWith('.json')) continue
    files[rel] = fs.readFileSync(full, 'utf8')
  }
  return files
}

export function repoSharedCorpusProblems(root = repoRoot) {
  return sharedCorpusProblems(repoCorpusFiles(root))
}

if (import.meta.main) {
  const problems = repoSharedCorpusProblems()
  if (problems.length > 0) {
    console.error(`shared-corpus:check failed (${problems.length}):`)
    for (const problem of problems) console.error(`- ${problem}`)
    process.exit(1)
  }
}
