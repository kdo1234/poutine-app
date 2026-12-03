// The commit gate's bounded related-test selection (docs/testing-strategy.md, Compact gates for
// agents). The import graph is the one `vitest related` walks: every test file's imports, as vite
// transforms them, without node_modules. A commit gate runs the test files within
// `relatedImportDepth` imports of a changed file (1: the test imports the changed file itself),
// not the whole transitive graph; the merge batch gate runs every test.
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

/**
 * How many imports a selected test may be from a changed file. Depth 2 is that bound
 * (scripts/dev/related-depth.mjs measured it).
 */
export const relatedImportDepth = 2

/** The repo-relative path of `file`, or null for a file outside the repo. */
function inside(root, file) {
  const path = relative(root, file)
  if (path === '' || path.startsWith('..') || isAbsolute(path)) return null
  return path.split(sep).join('/')
}

/**
 * The repo's test import graph from a vitest context: `tests`, every test file of the suite
 * (repo-relative, sorted), and `imports`, each reached repo file's direct imports (static and
 * dynamic, repo-relative). It transforms what `vitest related` transforms, once per file.
 */
export async function vitestImportGraph(ctx, root) {
  const specs = await ctx.globTestSpecifications()
  const direct = new Map()
  const importsOf = async (project, file) => {
    const env = project.vite.environments.ssr
    const transformed = env.moduleGraph.getModuleById(file)?.transformResult || await env.transformRequest(file)
    const deps = [...(transformed?.deps ?? []), ...(transformed?.dynamicDeps ?? [])]
    return deps.map((dep) => (dep.startsWith('/@fs/') ? dep.slice(4) : join(project.config.root, dep)))
      .filter((path) => !path.includes('node_modules') && existsSync(path))
  }
  let frontier = specs.map((spec) => [spec.project, spec.moduleId])
  while (frontier.length) {
    const fresh = frontier.filter(([, file]) => !direct.has(file))
    for (const [, file] of fresh) direct.set(file, [])
    const found = await Promise.all(fresh.map(async ([project, file]) => [project, file, await importsOf(project, file)]))
    frontier = []
    for (const [project, file, deps] of found) {
      direct.set(file, deps)
      for (const dep of deps) if (!direct.has(dep)) frontier.push([project, dep])
    }
  }
  const imports = new Map()
  for (const [file, deps] of direct) {
    const path = inside(root, file)
    if (path) imports.set(path, [...new Set(deps.map((dep) => inside(root, dep)).filter(Boolean))])
  }
  const tests = [...new Set(specs.map((spec) => inside(root, spec.moduleId)).filter(Boolean))].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
  return { tests, imports }
}

/**
 * The test files of `graph` within `depth` imports of a changed file, each with its distance: 0
 * for a changed test file, 1 for a test that imports a changed file, 2 for one that imports a
 * file that imports one, and so on. `depth` Infinity is what `vitest related` selects.
 */
export function testsWithinDepth(graph, changed, depth) {
  const importers = new Map()
  for (const [file, deps] of graph.imports) {
    for (const dep of deps) {
      if (!importers.has(dep)) importers.set(dep, [])
      importers.get(dep).push(file)
    }
  }
  const distance = new Map(changed.map((file) => [file, 0]))
  let frontier = [...changed]
  for (let step = 1; step <= depth && frontier.length; step += 1) {
    const next = []
    for (const file of frontier) {
      for (const importer of importers.get(file) ?? []) {
        if (distance.has(importer)) continue
        distance.set(importer, step)
        next.push(importer)
      }
    }
    frontier = next
  }
  const tests = new Set(graph.tests)
  return new Map([...distance].filter(([file]) => tests.has(file)).sort(([a], [b]) => a.localeCompare(b)))
}

/** `file` and every repo file it imports, directly or not (sorted): the inputs of a test file's pass. */
export function transitiveImports(graph, file) {
  const seen = new Set([file])
  const queue = [file]
  while (queue.length) {
    for (const dep of graph.imports.get(queue.pop()) ?? []) {
      if (seen.has(dep)) continue
      seen.add(dep)
      queue.push(dep)
    }
  }
  return [...seen].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

/** The number of test files `changed` selects at each depth of `depths` (Infinity: vitest related). */
export function selectedCountsByDepth(graph, changed, depths) {
  return Object.fromEntries(depths.map((depth) => [String(depth), testsWithinDepth(graph, changed, depth).size]))
}
