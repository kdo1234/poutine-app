/** One vitest project: its `test` block carries the include and exclude globs. */
export type NarrowableProject = { test?: Record<string, unknown> }

/** Narrows the base vitest config's projects to one module's test files (the mutation run). */
export function narrowProjects<Project extends NarrowableProject>(
  projects: Project[],
  tests: readonly string[],
  rootExclude?: readonly string[],
): Project[]
