/**
 * The one way a vitest test or suite is skipped (Y11; the Swift twin is
 * swift/PoutineGitCore/Sources/PoutineTestSkip/TestSkip.swift). The concern-owners check
 * `ci-no-silent-skip` fails on a raw `describe.skip`, `it.skipIf`, `ctx.skip()` or the like
 * anywhere else.
 *
 * Three kinds of skip:
 * - an OS-SCOPED test (it covers behaviour that exists on some operating systems only): `describeOnOs` /
 *   `itOnOs` name those systems. Elsewhere it is skipped, under CI too: nothing is missing. These calls
 *   are the record of which tests belong to which OS; any test without one belongs to all three.
 * - a REQUIRED test whose requirement this machine lacks (a tool, a built helper, a runtime):
 *   locally a visible skip that prints its reason; under CI (`CI` set, as `npm run ci` and
 *   the GitHub workflow do) the reason is a failure, so CI never passes without running it.
 * - an OPT-IN test (live services, real model renders, Docker): skipped unless its env flag is
 *   set, printing how to opt in. It is never part of CI.
 */
import { describe, it } from 'vitest'
import { hostPlatform } from '../../electron/platform/host.ts'

/** A reason the test cannot run here, or nothing when it can. */
export type MissingRequirement = string | false | null | undefined

export function runningInCi(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.CI?.trim().toLowerCase()
  return Boolean(value) && value !== '0' && value !== 'false'
}

/** True when the full tip gate runs (`POUTINE_GATE_FULL=1`), which has to run every security test. */
function runningFullGate(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.POUTINE_GATE_FULL === '1'
}

export type TestOs = 'darwin' | 'linux' | 'win32'

/** `describe` on the named systems; a skip that never fails elsewhere. */
export function describeOnOs(systems: readonly TestOs[], why: string): typeof describe.skip {
  if ((systems as readonly string[]).includes(hostPlatform())) return describe
  console.warn(`[not on ${hostPlatform()}] ${why}`)
  return describe.skip
}

/** `it` on the named systems; a skip that never fails elsewhere. */
export function itOnOs(systems: readonly TestOs[], why: string): typeof it.skip {
  if ((systems as readonly string[]).includes(hostPlatform())) return it
  console.warn(`[not on ${hostPlatform()}] ${why}`)
  return it.skip
}

/**
 * Throws under CI, and under the full gate when `mustRunInFullGate` is set (the sandbox security tests: a slot may skip
 * them, the heavy gate may not); otherwise prints the reason.
 */
export function noteRequiredSkip(reason: string, env: NodeJS.ProcessEnv = process.env, mustRunInFullGate = false): void {
  if (mustRunInFullGate && runningFullGate(env)) {
    throw new Error(`A required test would be skipped under the full gate: ${reason}. The gate must provide what it needs (skipPolicy.ts).`)
  }
  if (runningInCi(env)) {
    throw new Error(`A required test would be skipped under CI: ${reason}. CI must provide what it needs (skipPolicy.ts).`)
  }
  console.warn(`[skipped] ${reason}`)
}

/** `describe` when nothing is missing; otherwise a visible skip locally and a failure under CI. */
export function describeUnlessMissing(missing: MissingRequirement, options: { mustRunInFullGate?: boolean } = {}): typeof describe.skip {
  if (!missing) return describe
  noteRequiredSkip(missing, process.env, options.mustRunInFullGate)
  return describe.skip
}

/** `it` when nothing is missing; otherwise a visible skip locally and a failure under CI. */
export function itUnlessMissing(missing: MissingRequirement): typeof it.skip {
  if (!missing) return it
  noteRequiredSkip(missing)
  return it.skip
}

/**
 * For a check made inside a running test: returns true (the caller returns) after skipping it
 * with its reason, and fails the test under CI.
 */
export function skipTestIfMissing(ctx: { skip: (note?: string) => void }, missing: MissingRequirement): boolean {
  if (!missing) return false
  noteRequiredSkip(missing)
  ctx.skip(missing)
  return true
}

/** True when the opt-in env flag is set to 1. */
export function optedIn(flag: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return env[flag] === '1'
}

/**
 * `describe` when `enabled`; otherwise a skip that prints how to opt in (never a CI failure).
 * Once opted in, a missing requirement is a required skip (`describeUnlessMissing`).
 */
export function describeOptIn(enabled: boolean, howToOptIn: string, missing?: () => MissingRequirement): typeof describe.skip {
  if (!enabled) {
    console.info(`[opt-in, skipped] ${howToOptIn}`)
    return describe.skip
  }
  return describeUnlessMissing(missing?.())
}
