/**
 * Two table checks of scripts/check-concern-owners.mjs for the dependency supply chain (C2, DL2,
 * DL10, SC7). Neither needs the network: the advisory lookup is `npm run security:sca`
 * (osv-scanner) in scripts/ci.mjs.
 *
 * dependency-min-versions: `checks["dependency-min-versions"].rows` in
 * config/concern-owner-allowlist.json is one table of minimum versions; each row names its
 * `source`. Each upgrade raises its rows in the same commit.
 *   - npm: { source, name, min } rows. Every copy of the package in package-lock.json, and its
 *     package.json declaration when there is one, must be at least `min`. `min` may be a list of
 *     floors, one per major line (brace-expansion has copies on three majors): a copy passes when
 *     it is at least the floor of its own major, or at least the highest floor.
 *   - swiftPin: { source, name, min } rows (name is the SwiftPM identity). Every Package.resolved
 *     under ios/, mac/ and swift/ that pins the identity must pin at least `min`.
 *   - bundle: { source, name, file, min } rows. The generated JavaScriptCore bundle must name the
 *     package at least at `min` in its `// Bundled npm packages:` line (scripts/lib/jscBundle.mjs
 *     writes it), so a bundle built from an old copy fails.
 *   - define: { name, file, define, min } rows (source optional): `#define <define> <version>` in a
 *     vendored C header (zlib, the libgit2 security marker).
 * Every row must match something: a row whose package, pin, bundle or define is gone fails.
 *
 * install-scripts-allowlist: `checks["install-scripts-allowlist"]` is { allowed, count }. Every
 * package-lock.json entry with `hasInstallScript` must be one of `allowed`, and there are at most
 * `count` of them. `.npmrc` sets ignore-scripts=true, and `npm run deps:rebuild` runs the
 * allowlisted ones after `npm ci`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pushToMapList } from '../../src/domain/mapList.ts'

const versionShape = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/u

/** Numeric dotted versions; a prerelease sorts before its release. Returns <0, 0 or >0, or null when either is unreadable. */
export function compareVersions(left, right) {
  const a = versionShape.exec(String(left))
  const b = versionShape.exec(String(right))
  if (!a || !b) return null
  const aParts = a[1].split('.').map(Number)
  const bParts = b[1].split('.').map(Number)
  for (let index = 0; index < Math.max(aParts.length, bParts.length); index += 1) {
    const difference = (aParts[index] ?? 0) - (bParts[index] ?? 0)
    if (difference !== 0) return difference
  }
  if (a[2] === b[2]) return 0
  if (a[2] === undefined) return 1
  if (b[2] === undefined) return -1
  return a[2] < b[2] ? -1 : 1
}

const majorOf = (version) => String(version).split('.')[0]

/** The failure for `version` against one floor or a list of per-major floors, or null when it passes. */
export function belowFloor(version, min) {
  const floors = Array.isArray(min) ? min : [min]
  const sameMajor = floors.find((floor) => majorOf(floor) === majorOf(version))
  const highest = floors.reduce((top, floor) => (compareVersions(floor, top) > 0 ? floor : top), floors[0])
  const floor = sameMajor ?? highest
  const order = compareVersions(version, floor)
  if (order === null) return `has the unreadable version ${version}`
  return order < 0 ? `is ${version}, below ${floor}` : null
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** `{ version, path }` for every copy of `name` in package-lock.json. */
function lockfileCopies(lock, name) {
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
    .map(([path, entry]) => ({ path, version: entry.version }))
}

const declarationFields = ['dependencies', 'devDependencies', 'optionalDependencies']

function npmRowProblems(root, rows) {
  if (rows.length === 0) return []
  const manifest = readJson(join(root, 'package.json'))
  const lock = readJson(join(root, 'package-lock.json'))
  const problems = []
  for (const row of rows) {
    const label = `dependency-min-versions: ${row.name}`
    const copies = lockfileCopies(lock, row.name)
    if (copies.length === 0) problems.push(`${label} is not in package-lock.json; drop the row or fix its name.`)
    for (const copy of copies) {
      const failure = belowFloor(copy.version, row.min)
      if (failure) problems.push(`${label} in package-lock.json (${copy.path}) ${failure}.`)
    }
    for (const field of declarationFields) {
      const spec = manifest[field]?.[row.name]
      if (spec === undefined) continue
      const failure = belowFloor(String(spec).replace(/^[\^~>=v ]+/u, ''), row.min)
      if (failure) problems.push(`${label} in package.json ${field} ${failure}.`)
    }
  }
  return problems
}

const resolvedRoots = ['ios', 'mac', 'swift']
const resolvedSkipDirs = new Set(['.build', 'DerivedData', 'SourcePackages', 'node_modules', '.swiftpm'])

/** Every Package.resolved under ios/, mac/ and swift/, repo-relative. */
export function packageResolvedFiles(root) {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory() && !resolvedSkipDirs.has(entry.name)) walk(path)
      else if (entry.isFile() && entry.name === 'Package.resolved') found.push(relative(root, path).split(sep).join('/'))
    }
  }
  for (const top of resolvedRoots) if (existsSync(join(root, top))) walk(join(root, top))
  return found.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

function swiftPinProblems(root, rows) {
  if (rows.length === 0) return []
  const pinsByFile = packageResolvedFiles(root).map((file) => ({ file, pins: readJson(join(root, file)).pins ?? [] }))
  const problems = []
  for (const row of rows) {
    const label = `dependency-min-versions: ${row.name}`
    const pinned = pinsByFile.flatMap(({ file, pins }) => pins.filter((pin) => pin.identity === row.name).map((pin) => ({ file, version: pin.state?.version })))
    if (pinned.length === 0) problems.push(`${label} is in no Package.resolved; drop the row or fix its identity.`)
    for (const pin of pinned) {
      const failure = belowFloor(pin.version, row.min)
      if (failure) problems.push(`${label} in ${pin.file} ${failure}.`)
    }
  }
  return problems
}

function fileText(root, file) {
  return existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null
}

/** `{ name: version }` from a generated bundle's `// Bundled npm packages:` line. */
export function bundledPackages(text) {
  const line = /^\/\/ Bundled npm packages: (.*)$/mu.exec(text)
  if (!line) return null
  const found = {}
  for (const item of line[1].split(',').map((part) => part.trim()).filter(Boolean)) {
    const at = item.lastIndexOf('@')
    found[item.slice(0, at)] = item.slice(at + 1)
  }
  return found
}

function bundleProblems(root, rows) {
  const problems = []
  for (const row of rows) {
    const label = `dependency-min-versions: ${row.name} in ${row.file}`
    const text = fileText(root, row.file)
    const packages = text === null ? null : bundledPackages(text)
    if (packages === null) {
      problems.push(`${label}: the file or its "// Bundled npm packages:" line is missing; regenerate the bundle.`)
      continue
    }
    if (!(row.name in packages)) {
      problems.push(`${label}: the bundle does not name the package; drop the row or regenerate the bundle.`)
      continue
    }
    const failure = belowFloor(packages[row.name], row.min)
    if (failure) problems.push(`${label} ${failure}; upgrade and regenerate the bundle.`)
  }
  return problems
}

function defineProblems(root, rows) {
  const problems = []
  for (const row of rows) {
    const label = `dependency-min-versions: ${row.name}: #define ${row.define} in ${row.file}`
    const text = fileText(root, row.file)
    const match = text === null ? null : new RegExp(`^[ \\t]*#[ \\t]*define[ \\t]+${row.define}[ \\t]+"?(\\d+(?:\\.\\d+)*)"?[ \\t]*(?:/[*/].*)?$`, 'mu').exec(text)
    if (!match) {
      problems.push(`${label} is missing.`)
      continue
    }
    const failure = belowFloor(match[1], row.min)
    if (failure) problems.push(`${label} ${failure}.`)
  }
  return problems
}

const sources = { npm: npmRowProblems, swiftPin: swiftPinProblems, bundle: bundleProblems, define: defineProblems }
const sourceFields = { npm: ['name', 'min'], swiftPin: ['name', 'min'], bundle: ['name', 'min', 'file'], define: ['name', 'min', 'file', 'define'] }

/** A row's source: its `source`, or `define` for a vendored C header row ({name, min, file, define}). */
function rowSource(row) {
  return row?.source ?? (typeof row?.define === 'string' ? 'define' : undefined)
}

export function dependencyMinVersionProblems(root, allowlist) {
  const table = allowlist.checks?.['dependency-min-versions']
  if (table === undefined) return []
  if (!Array.isArray(table?.rows)) return ['dependency-min-versions: checks.dependency-min-versions.rows must be a list of rows.']
  const problems = []
  const bySource = new Map()
  for (const row of table.rows) {
    const source = rowSource(row)
    const fields = sourceFields[source]
    const minOk = typeof row?.min === 'string' || (Array.isArray(row?.min) && row.min.length > 0)
    if (!fields || !minOk || !fields.filter((field) => field !== 'min').every((field) => typeof row[field] === 'string' && row[field].length > 0)) {
      problems.push(`dependency-min-versions: a row must have a source (${Object.keys(sources).join(', ')}) and its fields; got ${JSON.stringify(row)}.`)
      continue
    }
    pushToMapList(bySource, source, row)
  }
  for (const [source, rows] of bySource) problems.push(...sources[source](root, rows))
  return problems
}

export function installScriptProblems(root, allowlist) {
  const block = allowlist.checks?.['install-scripts-allowlist']
  if (block === undefined) return []
  if (!block || !Array.isArray(block.allowed) || !Number.isInteger(block.count)) {
    return ['install-scripts-allowlist: checks.install-scripts-allowlist must be { allowed: [names], count }.']
  }
  const allowed = new Set(block.allowed)
  const lock = readJson(join(root, 'package-lock.json'))
  const scripted = Object.entries(lock.packages ?? {}).filter(([, entry]) => entry.hasInstallScript)
  const problems = []
  for (const [path] of scripted) {
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    if (!allowed.has(name)) {
      problems.push(`install-scripts-allowlist: ${path} runs an install script and is not in the allowlist (.npmrc ignore-scripts skips it; vet it before adding it and npm run deps:rebuild).`)
    }
  }
  if (scripted.length > block.count) {
    problems.push(`install-scripts-allowlist: ${scripted.length} lockfile entries run install scripts, above the pinned ${block.count}.`)
  }
  return problems
}
