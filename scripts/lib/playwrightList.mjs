/**
 * The gate's Playwright load check (scripts/gate.mjs failFastChecks, id `playwright-list`): `playwright test
 * --list` for every Playwright config loads each spec and its imports without launching a browser, so a spec
 * that cannot load (a bad import, a syntax error) fails the commit gate instead of the later e2e run.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { splitLines } from './splitLines.mjs'

/** The Playwright configs at the root of `root`, sorted. */
export function playwrightConfigs(root) {
  return readdirSync(root).filter((name) => /^playwright(?:\.[\w-]+)?\.config\.(?:ts|mjs|js)$/u.test(name)).sort()
}

/**
 * The environment of one config's listing: its own Playwright transform cache. Playwright writes each cached
 * file in place (writeFileSync), so listings that run side by side in one shared cache can read a half-written
 * module and report a false "does not provide an export named ...".
 */
export function playwrightListEnv(config, cacheRoot) {
  return { PWTEST_CACHE_DIR: join(cacheRoot, `playwright-cache-${config}`) }
}

export const playwrightListFix = 'fix the spec or the module it imports that the output names; recheck with `npx playwright test --config <config> --list`'

/**
 * Lists the tests of each config at once. `exec(config)` resolves to `{ code, text }`.
 * @returns {Promise<string[]>} one block of lines per config that failed to list, or listed no test
 */
export async function playwrightListProblems(configs, exec, tail = (text) => splitLines(text.trim()).slice(-12).join('\n')) {
  const results = await Promise.all(configs.map(async (config) => ({ config, result: await exec(config) })))
  return results.flatMap(({ config, result }) => {
    if (result.code !== 0) return [`${config} failed to list its tests:\n${tail(result.text)}`]
    if (!/Total: [1-9]\d* tests? in/u.test(result.text)) return [`${config} listed no test:\n${tail(result.text)}`]
    return []
  })
}
