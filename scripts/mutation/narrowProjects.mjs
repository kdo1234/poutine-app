import { matchesGlob } from 'node:path'

const defaultInclude = ['**/*.{test,spec}.?(c|m)[jt]s?(x)']

/**
 * Narrows the base vitest config's projects to one module's test files (the mutation run, L2466).
 * Each test file stays in the project that would run it in the normal suite, so a node-project test
 * keeps its `node` environment; a project left with no test file is dropped. The file list replaces the
 * project's globs (`exclude` is already applied), so only the module's tests run.
 */
export function narrowProjects(projects, tests, rootExclude = []) {
  const narrowed = []
  for (const project of projects) {
    const test = project.test ?? {}
    const matches = (file, globs) => globs.some((glob) => matchesGlob(file, glob))
    const files = tests.filter((file) => matches(file, test.include ?? defaultInclude) && !matches(file, test.exclude ?? rootExclude))
    if (files.length > 0) narrowed.push({ ...project, test: { ...test, include: files, exclude: [] } })
  }
  return narrowed
}
