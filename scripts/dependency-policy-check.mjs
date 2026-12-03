#!/usr/bin/env node
// Lints the repo's real package.json files. Skips node_modules, .claude worktrees, and build trees.
// Usage: node scripts/dependency-policy-check.mjs [root]
import { createRequire } from 'node:module'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { NpmPackageJsonLint, write } = createRequire(import.meta.url)('npm-package-json-lint')

const skipDirs = new Set([
  'node_modules',
  '.claude',
  '.git',
  'dist',
  'dist-electron',
  'out',
  'build',
  'coverage',
  'DerivedData',
  '.build',
  'duplication-reports',
  'playwright-report',
  'test-results',
  'release',
  'releases',
])

/** Regular package.json files under root. Symlinks and the skip directories are left out. */
export function packageJsonFiles(root) {
  const found = []
  const walk = (dir) => {
    let names
    try {
      names = readdirSync(dir)
    } catch {
      // best-effort: a directory that cannot be listed is skipped
      return
    }
    for (const name of names) {
      const path = join(dir, name)
      let info
      try {
        info = lstatSync(path)
      } catch {
        // best-effort: a path that cannot be stated is skipped
        continue
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        if (skipDirs.has(name)) continue
        walk(path)
        continue
      }
      if (name === 'package.json' && info.isFile()) found.push(path.replace(/\\/gu, '/'))
    }
  }
  walk(root)
  return found.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

function run(root, listOnly) {
  // macOS /var is a symlink to /private/var. Printed paths use the real directory.
  const resolved = realpathSync(root)
  const files = packageJsonFiles(resolved)
  if (listOnly) {
    for (const file of files) console.log(file)
    return files.length === 0 ? 1 : 0
  }
  if (files.length === 0) {
    console.error(`dependency-policy: no package.json under ${resolved}`)
    return 1
  }
  // The CLI globs from cwd and adds !**/node_modules/**, which walks .claude/worktrees.
  // The library API lints the parsed object and does not search the tree.
  const repo = dirname(dirname(fileURLToPath(import.meta.url)))
  const configFile = join(repo, '.npmpackagejsonlintrc.json')
  let errors = 0
  for (const file of files) {
    let packageJsonObject
    try {
      packageJsonObject = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      console.error(`${file}: ${error instanceof Error ? error.message : String(error)}`)
      errors += 1
      continue
    }
    const result = new NpmPackageJsonLint({
      cwd: resolved,
      packageJsonObject,
      packageJsonFilePath: file,
      configFile,
    }).lint()
    write(result, false)
    errors += result.errorCount
  }
  return errors > 0 ? 2 : 0
}

const invoked = import.meta.main
if (invoked) {
  const args = process.argv.slice(2)
  const listOnly = args.includes('--list')
  const rootArg = args.find((arg) => arg !== '--list')
  process.exit(run(resolve(rootArg ?? '.'), listOnly))
}
