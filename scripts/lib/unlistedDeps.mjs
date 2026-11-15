// Packages imported by production, scripts or tests and not declared (CH18).
// `@types/<name>` declares the type module `<name>` (mdast). Node builtins are not packages.
import { builtinModules } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { walkRepoFiles } from './scanExcludes.mjs'

const builtins = new Set(builtinModules)
const npmPackageName = /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/u
const importSpecifiers = [
  /\b(?:import|export)\b[^;'"`]*?\bfrom\s+['"]([^'"]+)['"]/gu,
  /\bimport\s+['"]([^'"]+)['"]/gu,
  /\brequire\(\s*['"]([^'"]+)['"]/gu,
  /\bimport\(\s*['"]([^'"]+)['"]/gu,
]

function withoutComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, ' '))
    .replace(/(^|[^\w:'"`\\])\/\/[^\n]*/gu, (match, before) => before + ' '.repeat(match.length - before.length))
}

/** True when `index` sits inside a quote. A specifier written as a fixture string is not an import. */
function insideString(text, index) {
  let quote = ''
  let escaped = false
  for (let cursor = 0; cursor < index; cursor += 1) {
    const char = text[cursor]
    if (escaped) {
      escaped = false
      continue
    }
    if (quote) {
      if (char === '\\') escaped = true
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'" || char === '`') quote = char
  }
  return quote !== ''
}

export function packageName(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || specifier.startsWith('bun:')) return null
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/')
    return name ? `${scope}/${name}` : null
  }
  const name = specifier.split('/')[0]
  if (!name || builtins.has(name) || !npmPackageName.test(name)) return null
  return name
}

export function declaredPackages(pkg, ignored = []) {
  const names = new Set([
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.devDependencies ?? {}),
    ...Object.keys(pkg?.optionalDependencies ?? {}),
    ...ignored,
  ])
  for (const name of [...names]) {
    if (name.startsWith('@types/') && name.length > '@types/'.length) names.add(name.slice('@types/'.length))
  }
  return names
}

export function unlistedInText(text, declared) {
  const source = withoutComments(String(text))
  const found = new Set()
  for (const pattern of importSpecifiers) {
    pattern.lastIndex = 0
    for (const match of source.matchAll(pattern)) {
      if (insideString(source, match.index ?? 0)) continue
      const name = packageName(match[1])
      if (name && !declared.has(name)) found.add(name)
    }
  }
  return [...found].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

const sourceRoots = ['electron', 'scripts', 'src', 'tests', 'eslint-rules', 'shared']
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])

/** Bare imports under the source roots that package.json and knip's ignore list do not declare. */
export function repoUnlistedPackages(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  let ignored = []
  try {
    ignored = JSON.parse(readFileSync(join(root, 'knip.json'), 'utf8')).ignoreDependencies ?? []
  } catch {
    // best-effort: a repo without knip.json has no ignore list
    ignored = []
  }
  const declared = declaredPackages(pkg, ignored)
  const found = new Set()
  for (const file of walkRepoFiles(root, sourceRoots, { extensions: sourceExtensions })) {
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file.rel)) continue
    for (const name of unlistedInText(readFileSync(file.path, 'utf8'), declared)) found.add(name)
  }
  return [...found].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}
