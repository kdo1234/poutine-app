/**
 * Environment for every git command (SEC-6). Scripts import this file by its
 * `.ts` path. Relative imports use a `.ts` extension, so that load does not depend on
 * extensionless resolution (the same constraint as atomicWrite.ts).
 *
 * Inherited `GIT_*` variables are dropped (author, committer, `GIT_INDEX_FILE`,
 * `GIT_DIR`, `GIT_WORK_TREE`, and the rest). Hardening variables are applied
 * last, so a caller cannot turn them off. Explicit non-`GIT_*` variables, and
 * explicit `GIT_*` variables that are not in the hardening set, are kept.
 * Telemetry is off too (PROD-1): git's own children (hooks, credential and
 * ssh helpers) inherit `withTelemetryOff`. Its imports use a `.ts`
 * extension, so the scripts' `.ts` load still resolves them.
 */
import { withTelemetryOff } from './telemetryOffEnv.ts'
import { hostPlatform } from './platform/host.ts'

const nullDevice = hostPlatform() === 'win32' ? 'NUL' : '/dev/null'

/** The SHA-1 empty tree: git knows it in every repository without storing it. */
const gitEmptyTreeOid = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** Environment every hardened git spawn gets. See gitCommand.ts for the full SEC-6 set. */
export const hardenedGitEnvironment: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: nullDevice,
  GIT_ATTR_NOSYSTEM: '1',
  GIT_ATTR_SOURCE: gitEmptyTreeOid,
  GIT_LITERAL_PATHSPECS: '1',
}

/** Inherited environment minus every `GIT_*` variable, plus the caller's explicit ones, the hardening variables and telemetry off. */
export function hardenedGitEnv(inherited: NodeJS.ProcessEnv, explicit: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(inherited)) {
    if (value === undefined || /^GIT_/iu.test(name)) continue
    env[name] = value
  }
  return withTelemetryOff({ ...env, ...explicit, ...hardenedGitEnvironment })
}

const hardenedGitConfigArgs: readonly string[] = [
  '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${nullDevice}`,
  '-c', `core.attributesFile=${nullDevice}`,
  '-c', 'core.sshCommand=false',
  '-c', 'commit.gpgSign=false',
  '-c', 'tag.gpgSign=false',
  '-c', 'gpg.program=false',
  '-c', 'gpg.openpgp.program=false',
  '-c', 'gpg.ssh.program=false',
  '-c', 'gpg.x509.program=false',
]

/**
 * `git` arguments with the hardening config prepended (global options must precede the subcommand).
 * `vaultRoot`: the one repository this call runs in (its path as written and its real path, which
 * git compares), allowed although another account may own its folder. Scripts load this file by its
 * `.ts` path; `gitCommand.ts` re-exports it.
 */
export function hardenedGitArgs(args: readonly string[], vaultRoot: readonly string[] = []): string[] {
  return [...hardenedGitConfigArgs, ...[...new Set(vaultRoot)].flatMap((path) => ['-c', `safe.directory=${path}`]), ...args]
}
