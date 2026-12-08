import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { infrastructureExitCode } from './lib/infraFailure.mjs'
import { offlineCause } from './lib/networkProbe.mjs'
import { cachedRulesArgs, runSemgrep, semgrepArgs, semgrepFileArgs, semgrepProblems, semgrepTimeoutSeconds } from './semgrep-check.mjs'

const repoRoot = join(__dirname, '..')
const regexpRule = 'javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp'
const policy = {
  suppressions: [
    { rule: regexpRule, paths: ['scripts/**', '**/*.test.ts'], reason: 'Repo tooling builds patterns from repo files.' },
    { rule: 'generic.secrets.security.detected-jwt-token.detected-jwt-token', paths: ['src/fixtures/asana.json'], reason: 'Pagination offsets.' },
  ],
  toleratedErrors: [],
}
const tolerating = { ...policy, toleratedErrors: [{ type: 'PartialParsing', paths: ['src/c.ts'], reason: 'Semgrep skips a construct and scans the rest.' }] }
const finding = (path, checkId = regexpRule) => ({ check_id: checkId, path, start: { line: 3 }, extra: { message: 'RegExp() called with a variable\nmore' } })

describe('Semgrep triage (security:sast:check)', () => {
  it('names the file and rule of a timeout as an infrastructure problem, and exits 75 for it alone', () => {
    const timeout = { type: ['Timeout', [{ path: 'src/app/AppShellInner.tsx' }]], rule_id: 'javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag' }
    const problems = semgrepProblems({ results: [], errors: [timeout] }, tolerating, { stale: false })
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^infrastructure: semgrep timed out after \d+s in src\/app\/AppShellInner\.tsx on rule javascript\.lang\.security\.audit\.unknown-value-with-script-tag/u)
    expect(semgrepArgs).toContain(String(semgrepTimeoutSeconds))
    const run = (report) => {
      const file = join(repoRoot, `node_modules/.cache/semgrep-timeout-${process.pid}.json`)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify(report))
      try {
        return spawnSync(process.execPath, ['scripts/semgrep-check.mjs', '--files', 'a.ts', '--report', file], { cwd: repoRoot, encoding: 'utf8' }).status
      } finally {
        rmSync(file, { force: true })
      }
    }
    expect(run({ results: [], errors: [timeout] })).toBe(infrastructureExitCode)
    expect(run({ results: [finding('src/x.ts')], errors: [timeout] })).toBe(1)
  })

  it('passes a report whose every finding a suppression covers, tolerating partial parses', () => {
    const report = {
      results: [finding('scripts/a.mjs'), finding('src/b.test.ts'), finding('src/fixtures/asana.json', 'generic.secrets.security.detected-jwt-token.detected-jwt-token')],
      errors: [{ type: ['PartialParsing', [{ path: 'src/c.ts' }]] }],
    }
    expect(semgrepProblems(report, tolerating)).toEqual([])
  })

  it('tolerates a partial parse only in the files an entry names, and fails an entry nothing matches', () => {
    const elsewhere = { results: [finding('scripts/a.mjs'), finding('src/fixtures/asana.json', 'generic.secrets.security.detected-jwt-token.detected-jwt-token')], errors: [{ type: ['PartialParsing', [{ path: 'electron/preload.ts' }]] }] }
    expect(semgrepProblems(elsewhere, tolerating)).toEqual([
      'scan error: PartialParsing in electron/preload.ts',
      'stale: the toleration of PartialParsing in src/c.ts matches no scan error; remove it.',
    ])
    expect(semgrepProblems(elsewhere, tolerating, { stale: false })).toEqual(['scan error: PartialParsing in electron/preload.ts'])
    const unnamed = { ...policy, toleratedErrors: [{ type: 'PartialParsing', reason: 'Semgrep skips a construct and scans the rest.' }] }
    expect(semgrepProblems({ results: elsewhere.results, errors: [] }, unnamed, { stale: false })).toEqual(['policy: the toleration of PartialParsing names no paths.'])
  })

  it('fails a finding no suppression covers: another path or another rule', () => {
    const report = { results: [finding('scripts/a.mjs'), finding('src/app/x.ts'), finding('src/fixtures/asana.json', 'generic.secrets.security.detected-jwt-token.detected-jwt-token'), finding('scripts/b.mjs', 'javascript.lang.security.audit.spawn-shell-true.spawn-shell-true')] }
    expect(semgrepProblems(report, policy)).toEqual([
      `finding: src/app/x.ts:3 ${regexpRule}: RegExp() called with a variable`,
      'finding: scripts/b.mjs:3 javascript.lang.security.audit.spawn-shell-true.spawn-shell-true: RegExp() called with a variable',
    ])
  })

  it('fails a stale suppression and one without a reason', () => {
    const report = { results: [finding('scripts/a.mjs')] }
    const withoutReason = { ...policy, suppressions: [{ ...policy.suppressions[0], reason: ' ' }, policy.suppressions[1]] }
    expect(semgrepProblems(report, withoutReason)).toEqual([
      `policy: the suppression of ${regexpRule} has no reason.`,
      'stale: the suppression of generic.secrets.security.detected-jwt-token.detected-jwt-token in src/fixtures/asana.json matches no finding; remove it.',
    ])
  })

  it('reports an unused matchesOn suppression as stale only on the systems it names', () => {
    const only = { suppressions: [{ ...policy.suppressions[0], matchesOn: ['win32'] }] }
    expect(semgrepProblems({ results: [] }, only, { platform: 'darwin' })).toEqual([])
    expect(semgrepProblems({ results: [] }, only, { platform: 'win32' })).toEqual([expect.stringContaining('stale: the suppression of')])
    expect(semgrepProblems({ results: [finding('scripts/a.mjs')] }, only, { platform: 'darwin' })).toEqual([])
  })

  it('reports an unused matchesOn toleration as stale only on the systems it names', () => {
    const only = { suppressions: [], toleratedErrors: [{ type: 'PartialParsing', paths: ['src/c.ts'], reason: 'r', matchesOn: ['win32'] }] }
    expect(semgrepProblems({ results: [] }, only, { platform: 'darwin' })).toEqual([])
    expect(semgrepProblems({ results: [] }, only, { platform: 'win32' })).toEqual([expect.stringContaining('stale: the toleration of')])
  })

  it('a commit gate scan of some files reports no stale suppression, but still an uncovered finding', () => {
    const report = { results: [finding('scripts/a.mjs'), finding('src/app/x.ts')] }
    expect(semgrepProblems(report, policy, { stale: false })).toEqual([`finding: src/app/x.ts:3 ${regexpRule}: RegExp() called with a variable`])
  })

  it('scans named files through the tree walk, so .semgrepignore still applies', () => {
    expect(semgrepFileArgs(['src/a.ts', 'swift/b.c'])).toEqual([...semgrepArgs.slice(0, -1), '--include', 'src/a.ts', '--include', 'swift/b.c', '.'])
  })

  it('fails a file Semgrep could not parse at all and a rule that timed out', () => {
    const report = {
      results: [finding('scripts/a.mjs'), finding('src/fixtures/asana.json', 'generic.secrets.security.detected-jwt-token.detected-jwt-token')],
      errors: [{ type: 'Syntax error', path: 'src/d.test.ts' }, { type: 'Timeout', path: 'electron/main.ts', rule_id: 'express-ssrf' }],
    }
    expect(semgrepProblems(report, policy)).toEqual(['scan error: Syntax error in src/d.test.ts', `infrastructure: semgrep timed out after ${semgrepTimeoutSeconds}s in electron/main.ts on rule express-ssrf; the machine was starved or the rule is slow on this file. Rerun the scan.`])
  })

  it('runs Poutine\'s own rules against their fixture: each flags what it should and nothing else', () => {
    const result = spawnSync('semgrep', ['--test', '--metrics=off', 'config/semgrep-rules'], { cwd: repoRoot, encoding: 'utf8' })
    // The scan is the installed semgrep. A machine without that program reports the miss; it does not invent a pass.
    // The miss is ENOENT, or EACCES when a PATH entry cannot be searched (WSL's /mnt/c folders): execvp reports that.
    if (result.error) {
      expect(['ENOENT', 'EACCES']).toContain(result.error.code)
      expect(result.error.message).toMatch(/semgrep/u)
      return
    }
    expect(result.stdout).toMatch(/All tests passed/u)
    expect(result.status).toBe(0)
  })

  it('names no network as the cause of a failed scan, and scans with the cached rules when it has them', async () => {
    const offline = async () => 'cannot resolve semgrep.dev: ENOTFOUND'
    const failing = { status: 2, stdout: '' }
    await expect(runSemgrep(semgrepArgs, { probe: offline, exists: () => false, scan: () => failing })).rejects.toThrow(/semgrep exited 2: the sast step has no network \(cannot resolve semgrep\.dev: ENOTFOUND\) and no cached p\/default rules/u)
    await expect(runSemgrep(semgrepArgs, { probe: async () => null, exists: () => true, scan: () => failing })).rejects.toThrow(/^semgrep exited 2$/u)
    const seen = []
    const prefixed = `home.u..cache.poutine.semgrep.${regexpRule}`
    const cachedReport = { results: [finding('scripts/a.mjs', prefixed), finding('scripts/b.mjs', 'config.semgrep-rules.own-rule')], errors: [{ type: 'Timeout', rule_id: prefixed }] }
    const report = await runSemgrep(semgrepArgs, { probe: offline, cache: '/cache/p-default.yaml', exists: () => true, read: () => JSON.stringify({ rules: [{ id: regexpRule }] }), scan: (args) => { seen.push(args); return { status: 0, stdout: JSON.stringify(cachedReport) } } })
    expect(seen[0]).toEqual(cachedRulesArgs(semgrepArgs, '/cache/p-default.yaml'))
    expect(seen[0]).not.toContain('p/default')
    // Semgrep puts the cached file's folder before each of its rule ids; the suppressions name the registry's ids.
    // Poutine's own rules are not in the cached file and keep their ids.
    expect(report.results.map((result) => result.check_id)).toEqual([regexpRule, 'config.semgrep-rules.own-rule'])
    expect(report.errors[0].rule_id).toBe(regexpRule)
    expect(semgrepProblems({ results: report.results }, policy, { stale: false })).toEqual(['finding: scripts/b.mjs:3 config.semgrep-rules.own-rule: RegExp() called with a variable'])
    await expect(runSemgrep(semgrepArgs, { probe: offline, exists: () => true, read: () => 'rules: [', scan: () => ({ status: 0, stdout: '{}' }) })).rejects.toThrow(/are not the registry's JSON/u)
  })

  it('caches the registry rules after an online scan that had none, and reports a failed fetch', async () => {
    const written = []
    const ok = { status: 0, stdout: '{}' }
    await runSemgrep(semgrepArgs, { probe: async () => null, cache: '/c/p.yaml', exists: () => false, scan: () => ok, fetchRules: async () => ({ ok: true, text: async () => 'rules: []' }), write: (file, text) => written.push([file, text]) })
    expect(written).toEqual([['/c/p.yaml', 'rules: []']])
    await runSemgrep(semgrepArgs, { probe: async () => null, cache: '/c/p.yaml', exists: () => false, scan: () => ok, fetchRules: async () => ({ ok: false, status: 503 }), write: (file, text) => written.push([file, text]) })
    expect(written).toHaveLength(1)
  })

  it('reports why a host cannot be reached', async () => {
    expect(await offlineCause('x.example', async () => ({ address: '1.2.3.4' }))).toBeNull()
    expect(await offlineCause('x.example', async () => { throw Object.assign(new Error('boom'), { code: 'ENOTFOUND' }) })).toBe('cannot resolve x.example: ENOTFOUND')
  })

  it('scans with the registry p/default rules, no metrics, and a timeout that holds under load', () => {
    expect(semgrepArgs).toEqual(expect.arrayContaining(['--config', 'p/default', 'config/semgrep-rules', '--oss-only', '--metrics=off', '--json', '--timeout', String(semgrepTimeoutSeconds)]))
    expect(JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts['security:sast:check']).toBe('node scripts/semgrep-check.mjs')
  })

  it('gives every suppression in config/semgrep-policy.json a rule, paths and a one-line reason', () => {
    const real = JSON.parse(readFileSync(join(repoRoot, 'config', 'semgrep-policy.json'), 'utf8'))
    expect(real.suppressions.length).toBeGreaterThan(0)
    for (const entry of [...real.suppressions, ...real.toleratedErrors]) {
      expect(entry.reason).toMatch(/^[^\n]{10,240}$/u)
    }
    for (const entry of real.suppressions) {
      expect(entry.rule).toMatch(/^[\w.-]+\.[\w-]+$/u)
      expect(entry.paths.length).toBeGreaterThan(0)
      if (entry.linePattern) expect(() => new RegExp(entry.linePattern, 'u')).not.toThrow()
    }
    const namedFiles = real.suppressions
      .filter((entry) => entry.rule === regexpRule)
      .flatMap((entry) => entry.paths)
      .filter((glob) => !/[*?]/.test(glob))
    expect(namedFiles).toEqual([])
  })

  it('suppresses a non-literal regexp by the source window, not by the file name', () => {
    const shaped = {
      suppressions: [{
        rule: regexpRule,
        paths: ['src/**'],
        linePattern: 'escapeRegExp',
        reason: 'The variable part goes through escapeRegExp.',
      }],
    }
    // Line 41 of noteAssetCopy.ts is the escaped regexp. A different line in that file is not covered.
    const covered = { check_id: regexpRule, path: 'src/app/noteAssetCopy.ts', start: { line: 41 }, end: { line: 41 }, extra: { message: 'RegExp() called with a variable' } }
    const another = { ...covered, start: { line: 1 }, end: { line: 1 } }
    expect(semgrepProblems({ results: [covered] }, shaped)).toEqual([])
    expect(semgrepProblems({ results: [another] }, shaped)).toEqual([
      `finding: src/app/noteAssetCopy.ts:1 ${regexpRule}: RegExp() called with a variable`,
      `stale: the suppression of ${regexpRule} in src/** (linePattern escapeRegExp) matches no finding; remove it.`,
    ])
  })
})

describe('semgrepProblems on Windows paths', () => {
  it('matches a policy glob written with / against a finding path written with a backslash', () => {
    const policy = { suppressions: [{ rule: 'r', paths: ['scripts/**'], reason: 'ok' }], toleratedErrors: [] }
    const finding = { check_id: 'r', path: ['scripts', 'lib', 'x.mjs'].join(String.fromCharCode(92)), start: { line: 1 }, extra: { message: 'm' } }
    expect(semgrepProblems({ results: [finding], errors: [] }, policy)).toEqual([])
  })
})
