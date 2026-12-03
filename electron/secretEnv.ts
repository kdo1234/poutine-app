/**
 * The one place that builds a coding-agent or sandbox child's secret
 * environment and keeps those secrets out of argv (SEC-3). A launcher writes
 * its secrets to an owner-only env file or to the child's environment through
 * this module, and every launcher checks its final argument list with
 * `assertCredentialsNotInArgv` before it spawns.
 */
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { joinUnderPath } from '../src/domain/vaultPathIdentity'
import { writeFileAtomicSync } from './atomicWrite'
import { userCodingAgentCliEnv } from './codingAgentEnv'

/** Writes a file only its owner can read, failing when it already exists. */
export function writeOwnerOnlyFile(path: string, body: string): void {
  writeFileAtomicSync(path, body, { mode: 0o600, exclusive: true })
}

/**
 * Writes `secret-env.json` in `scratchDir` with the keys in code-point order
 * and returns the helper's `--env-file <path>` arguments, or none when there
 * is no secret.
 */
export function secretEnvFileArgs(scratchDir: string, env: Readonly<Record<string, string>>): string[] {
  const keys = Object.keys(env).sort(compareCodePoints)
  if (keys.length === 0) return []
  const path = joinUnderPath(scratchDir, 'secret-env.json')
  writeOwnerOnlyFile(path, JSON.stringify(Object.fromEntries(keys.map((key) => [key, env[key] ?? '']))))
  return ['--env-file', path]
}

/**
 * Throws when a secret appears in `args`. A secret of four or more characters
 * matches anywhere in an argument; a shorter one matches a whole argument or
 * the value of a `NAME=value` argument, so a short secret is never skipped.
 * An empty secret carries nothing and is ignored.
 */
export function assertCredentialsNotInArgv(args: readonly string[], secrets: readonly string[]): void {
  for (const secret of secrets) {
    const needle = secret.trim()
    if (needle === '') continue
    const found = needle.length >= 4
      ? args.some((arg) => arg.includes(needle))
      : args.some((arg) => arg === needle || arg.endsWith(`=${needle}`))
    if (found) throw new Error('A credential must stay out of the process arguments.')
  }
}

/** The bearer of Poutine's chat-tools server reaches Codex in this variable, never in argv. */
export const codexMcpTokenEnvVar = 'POUTINE_MCP_TOKEN'

/** The environment of every Codex launch of a run (the listings and the run itself). */
export function codexRunEnv(env: Record<string, string>, mcpToken: string): Record<string, string> {
  return { ...userCodingAgentCliEnv(env), [codexMcpTokenEnvVar]: mcpToken }
}

/** The API key the Codex SDK object carries: the OpenAI key, else the Codex one. */
export function codexApiKey(env: Readonly<Record<string, string>>): string | undefined {
  return env.OPENAI_API_KEY || env.CODEX_API_KEY || undefined
}
