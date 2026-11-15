import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { summarizePlaywrightOutput, summarizeProbeOutput, summarizeSwiftOutput, summarizeVitestJson, summarizeVitestRun, tailOutput, unhandledErrorLines, unhandledVitestErrors } from './gate-summaries.mjs'

describe('gate summaries', () => {
  it('names an unhandled rejection from a real vitest run, whose JSON report counts no failure', () => {
    const fixture = 'scripts/lib/fixtures/gate-failures-first'
    const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', `${fixture}/vitest.config.mjs`, 'unhandled', '--reporter=dot'], { encoding: 'utf8' })
    expect(run.status).toBe(1)
    const errors = unhandledVitestErrors(`${run.stdout}${run.stderr}`)
    expect(errors).toEqual([{ kind: 'rejection', message: 'Error: down', file: 'unhandled.fixture.mjs', test: 'leaves a rejection unhandled' }])
    const report = { numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, testResults: [{ name: 'unhandled.fixture.mjs', status: 'passed', assertionResults: [] }] }
    expect(summarizeVitestRun(report, `${run.stdout}${run.stderr}`)).toEqual({
      counts: '1 passed, 0 failed, 0 skipped, 1 unhandled error',
      failures: ['  ✘ 1 unhandled rejection in unhandled.fixture.mjs (leaves a rejection unhandled): Error: down'],
    })
    expect(summarizeVitestRun(report, 'no errors here')).toEqual(summarizeVitestJson(report))
  }, 60_000)

  it('groups repeated unhandled errors and shortens a long test name', () => {
    const error = { kind: 'error', message: 'TypeError: x is undefined', file: 'src/a.test.ts', test: 'a'.repeat(70) }
    expect(unhandledErrorLines([error, error, { ...error, file: null, test: null }])).toEqual([
      `2 unhandled errors in src/a.test.ts (${'a'.repeat(60)}…): TypeError: x is undefined`,
      '1 unhandled error: TypeError: x is undefined',
    ])
  })

  it('reports vitest counts and only the failing tests with their first error lines', () => {
    const summary = summarizeVitestJson({
      numPassedTests: 10,
      numFailedTests: 1,
      numPendingTests: 2,
      testResults: [
        { name: '/repo/src/a.test.ts', status: 'passed', assertionResults: [{ status: 'passed', fullName: 'a works' }] },
        { name: '/repo/src/b.test.ts', status: 'failed', assertionResults: [{ status: 'failed', fullName: 'b saves', failureMessages: ['AssertionError: expected 1 to be 2\n    at b.test.ts:4'] }] },
        { name: '/repo/src/c.test.ts', status: 'failed', message: 'Cannot find module ./x', assertionResults: [] },
      ],
    })
    expect(summary.counts).toBe('10 passed, 1 failed, 2 skipped')
    expect(summary.failures).toHaveLength(2)
    expect(summary.failures[0]).toContain('b saves')
    expect(summary.failures[0]).toContain('expected 1 to be 2')
    expect(summary.failures[1]).toContain('c.test.ts (file failed to run)')
    expect(summary.failures.join('\n')).not.toContain('a works')
  })

  it('keeps a property failure assertion that the six-line counterexample trim would drop', () => {
    const message = [
      'Error: [prop] vault save boundary + index failed (replay: POUTINE_PROP_SEED=1392600111 plus the path below).',
      'Property failed after 28 tests',
      '{ seed: 1392600111, path: "27:0:0:2:1:3:6:8:8:10:10:7:7", endOnFailure: true }',
      'Counterexample: [[null,null,null],[{"op":"create","slot":0,"name":"Alpha"},{"op":"appDelete","slot":0},{"op":"raceSave","slot":0,"field":"name","value":"Alpha"}]]',
      'Shrunk 12 time(s)',
      'Hint: Enable verbose mode in order to have the list of all failing values encountered during the run',
      '    at assertProperty (src/test/propertyTesting.ts:72:11)',
      '    at runScenario (src/services/vaultSaveBoundary.prop.test.ts:598:11)',
      'Caused by: AssertionError: step 4 {"op":"raceSave","slot":0,"field":"name","value":"Alpha"}: index != vault: expected [] to deeply equal [{"id":"t1"}]',
    ].join('\n')
    const summary = summarizeVitestJson({
      numPassedTests: 0,
      numFailedTests: 1,
      numPendingTests: 0,
      testResults: [{
        name: '/repo/src/services/vaultSaveBoundary.prop.test.ts',
        status: 'failed',
        assertionResults: [{ status: 'failed', fullName: 'vault save boundary + index', failureMessages: [message] }],
      }],
    })
    expect(summary.failures[0]).toContain('path: "27:0:0:2:1:3:6:8:8:10:10:7:7"')
    expect(summary.failures[0]).toContain('step 4 {"op":"raceSave","slot":0,"field":"name","value":"Alpha"}: index != vault')
    expect(summary.failures[0]).not.toContain('at assertProperty')
  })

  it('does not keep a later line of an ordinary assertion', () => {
    const message = [
      'AssertionError: expected 1 to be 2',
      '    at ordinary.test.ts:1',
      '    at ordinary.test.ts:2',
      '    at ordinary.test.ts:3',
      '    at ordinary.test.ts:4',
      '    at ordinary.test.ts:5',
      'Caused by: AssertionError: step 9 {"op":"raceSave"}: index != vault: expected [] to deeply equal []',
    ].join('\n')
    const summary = summarizeVitestJson({
      numPassedTests: 0,
      numFailedTests: 1,
      numPendingTests: 0,
      testResults: [{
        name: '/repo/src/ordinary.test.ts',
        status: 'failed',
        assertionResults: [{ status: 'failed', fullName: 'ordinary', failureMessages: [message] }],
      }],
    })
    expect(summary.failures[0]).toContain('expected 1 to be 2')
    expect(summary.failures[0]).not.toContain('step 9')
  })

  it('takes a property assertion from the run text when the JSON message stopped at the counterexample', () => {
    const message = [
      'Error: [prop] vault save boundary + index failed (replay: POUTINE_PROP_SEED=1392600111 plus the path below).',
      'Property failed after 28 tests',
      '{ seed: 1392600111, path: "27:0:0:2:1:3:6:8:8:10:10:7:7", endOnFailure: true }',
      'Counterexample: [[null,null,null],[{"op":"raceSave","slot":0,"field":"name","value":"Alpha"}]]',
      'Shrunk 12 time(s)',
      'Hint: Enable verbose mode in order to have the list of all failing values encountered during the run',
    ].join('\n')
    const text = [
      message,
      ' ❯ propertyTesting.ts:72:11',
      'Caused by: Error: Property failed after 28 tests',
      '{ seed: 1392600111, path: "27:0:0:2:1:3:6:8:8:10:10:7:7", endOnFailure: true }',
      'Caused by: AssertionError: step 4 {"op":"raceSave","slot":0,"field":"name","value":"Alpha"}: index != vault: expected [] to deeply equal [{"id":"t1"}]',
    ].join('\n')
    const report = {
      numPassedTests: 0,
      numFailedTests: 1,
      numPendingTests: 0,
      testResults: [{
        name: '/repo/src/services/vaultSaveBoundary.prop.test.ts',
        status: 'failed',
        assertionResults: [{ status: 'failed', fullName: 'vault save boundary + index', failureMessages: [message] }],
      }],
    }
    const summary = summarizeVitestRun(report, text)
    expect(summary.failures[0]).toContain('path: "27:0:0:2:1:3:6:8:8:10:10:7:7"')
    expect(summary.failures[0]).toContain('step 4 {"op":"raceSave","slot":0,"field":"name","value":"Alpha"}: index != vault')
  })

  it('caps a long failure list', () => {
    const results = Array.from({ length: 30 }, (_, index) => ({ name: `f${index}`, status: 'failed', assertionResults: [{ status: 'failed', fullName: `t${index}`, failureMessages: ['x'] }] }))
    const summary = summarizeVitestJson({ testResults: results })
    expect(summary.failures).toHaveLength(21)
    expect(summary.failures.at(-1)).toContain('and 10 more')
  })

  it('reports playwright counts and each numbered failure with its error', () => {
    const summary = summarizePlaywrightOutput([
      '  ✓   1 tests/a.e2e.ts:3:1 › ok (1.0s)',
      '',
      '  1) tests/b.e2e.ts:9:1 › saves a note ',
      '',
      '    Error: Timeout 15000ms exceeded while waiting on the predicate',
      '',
      '  1 failed',
      '    tests/b.e2e.ts:9:1 › saves a note ',
      '  101 passed (8.5m)',
    ].join('\n'))
    expect(summary.counts).toBe('1 failed, 101 passed')
    expect(summary.failures).toEqual(['  ✘ 1) tests/b.e2e.ts:9:1 › saves a note\n      Error: Timeout 15000ms exceeded while waiting on the predicate'])
  })

  it('keeps swift errors and failed tests, not passing lines or source excerpts', () => {
    const summary = summarizeSwiftOutput([
      '􁁛  Test aPasses() passed after 0.1 seconds.',
      '/repo/A.swift:3:5: error: cannot find x in scope',
      '[0;36m160 |[0;0m         // the connection failed are still delivered',
      '􀢄  Test bFails() recorded an issue at B.swift:9:3: Expectation failed',
      '** BUILD FAILED **',
      'Executed 3 tests, with 0 failures (0 unexpected) in 0.038 (0.039) seconds',
      '􁁛  Test run with 10 tests in 2 suites passed after 1.0 seconds with 0 issues.',
    ].join('\n'))
    expect(summary.failures).toEqual([
      '  /repo/A.swift:3:5: error: cannot find x in scope',
      '  􀢄  Test bFails() recorded an issue at B.swift:9:3: Expectation failed',
      '  ** BUILD FAILED **',
    ])
  })

  it('reports the probe result line and its FAIL checks', () => {
    const summary = summarizeProbeOutput('iOS device index probe on iPad: FAIL (1 of 24 checks) in 2 min\n  PASS a\n  FAIL background the background sync is indexed — backgroundPathIndexed 2\n')
    expect(summary.counts).toBe('iOS device index probe on iPad: FAIL (1 of 24 checks) in 2 min')
    expect(summary.failures).toEqual(['  FAIL background the background sync is indexed — backgroundPathIndexed 2'])
  })

  it('tails other output', () => {
    expect(tailOutput('a\nb\nc\n', 2)).toBe('  b\n  c')
  })
})
