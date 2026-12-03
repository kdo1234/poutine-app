import { splitLines } from './lib/splitLines.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirBin, pgrepBin, shBin, testBin } from './lib/systemBins.mjs'
import { gitBin } from './lib/gitBin.mjs'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { hostPlatform } from '../electron/platform/host.ts'
import { describe, expect, it, vi } from 'vitest'
import { itOnOs } from '../src/test/skipPolicy.ts'
import packageJson from '../package.json' with { type: 'json' }
import vitestConfig, { benchProject as configBenchProject, benchFiles } from '../vitest.config.ts'
import { failureStore } from './lib/gateFailures.mjs'
import { findPass, recordPass, stepInputs } from './lib/gatePasses.mjs'
import { slowTestsRequested, slowVitestFiles } from './lib/slowTests.mjs'
import { planTrailerProblems, benchProject, commitGatePieces, failFastChecks, runFailFast, withoutFailFastTests, securityPieces, commitPlan, mainCheckout, mainCheckoutFromCommonDir, fullModeLine, fullVitestScope, gateCacheDir, hygieneReport, launchPortableTool, nodeModulesCloneArgs, fullBenchArgs, pathMatchedTests, quickDecision, relatedPlan, snapshotChangedFiles, quickExtraTests, quickGatePieces, scopedTestsFor, wholeSuiteFile, quickModeLine, concurrentGateBytes, gateRunsOneAtATime, runCommitGate, swiftModeLine, swiftPieces, swiftSelectionFor, testNamesPath, unqueuedRelatedFileCap, vitestWorkerCap, vitestWorkerFloor, vitestWorkerOverloadFloor, vitestWorkers, withStagedSnapshot, workingTreeHygiene, swiftPathMentions, vitestPieceEnv, stagedChildEnv, boundedSelection, withTestFileReuse, vitestCountLine, passedTestFiles, recordTestFileOutcome, wholeSuiteSelection } from './gate.mjs'
import { relatedImportDepth } from './lib/relatedSelection.mjs'
import { failFastScripts, failFastTests, generatedFix, generatedOutcome, receivedDiffLines, testFixLines, vitestFailureLines } from './lib/failFast.mjs'
import { useTempDirs } from '../src/test/tempDirs.ts'

const repoRoot = join(import.meta.dirname, '..')
const windows = hostPlatform() === 'win32'
const heavyScript = (file) => file.split(sep).join('/').endsWith('scripts/heavy_run.py')
const isHeavy = (piece) => (windows ? piece.command === 'python' && heavyScript(piece.args[0]) : piece.command.endsWith('scripts/heavy-run.sh'))
const heavyArgs = (piece) => (windows ? piece.args.slice(1) : piece.args)

const temp = useTempDirs('poutine-', { until: 'all' })

describe('npm run gate', () => {
  it('starts the status page rebuild after a passing --staged gate and not after a failing one', async () => {
    const { afterStagedGate } = await import('./gate.mjs')
    const refresh = vi.fn()
    expect(afterStagedGate(0, refresh)).toBe(0)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(afterStagedGate(1, refresh)).toBe(1)
    expect(afterStagedGate(130, refresh)).toBe(130)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('starts the status page rebuild after a passing gate in a gate-wt root, not after a failing one or outside gate-wt', async () => {
    const { afterGate } = await import('./gate.mjs')
    const refresh = vi.fn()
    const runDir = '/run'
    expect(afterGate(0, '/run/gate-wt/poutine-abc', refresh, runDir)).toBe(0)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(afterGate(1, '/run/gate-wt/poutine-abc', refresh, runDir)).toBe(1)
    expect(afterGate(0, '/dev/poutine', refresh, runDir)).toBe(0)
    expect(afterGate(0, '/run/gate-wt', refresh, runDir)).toBe(0)
    expect(afterGate(0, '/run/gate-wt/poutine-abc', refresh, '')).toBe(0)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('exits 64 when --only names no gate, also when started through a symlinked path (a --staged snapshot under /var)', () => {
    const link = join(temp.make('poutine-gate-link-'), 'scripts')
    symlinkSync(join(process.cwd(), 'scripts'), link)
    for (const [script, args] of [['scripts/gate.mjs', ['--only']], ['scripts/gate.mjs', ['--only', ',']], [join(link, 'gate.mjs'), ['--only']]]) {
      const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })
      expect(result.status, args.join(' ')).toBe(64)
      expect(result.stderr).toContain('nothing ran')
      expect(result.stdout).not.toContain('PASS')
    }
    rmSync(dirname(link), { recursive: true, force: true })
  })

  // S14: a dependency upgrade's node_modules typings keep their publish times, so plain `tsc -b` called them up to date.
  it('forces tsc when the change touches package.json or package-lock.json', () => {
    const tscArgs = (pieces) => pieces.find((piece) => piece.id === 'tsc').args.slice(1)
    expect(tscArgs(commitGatePieces('/tmp/poutine-gate-pieces', relatedPlan(['package-lock.json', 'src/domain/note.ts'])))).toEqual(['-b', '--force'])
    expect(tscArgs(quickGatePieces('/tmp/poutine-gate-quick', ['package.json'], 0))).toEqual(['-b', '--force'])
    expect(tscArgs(commitGatePieces('/tmp/poutine-gate-pieces', relatedPlan(['src/domain/note.ts'])))).toEqual(['-b'])
    expect(tscArgs(commitGatePieces('/tmp/poutine-gate-pieces'))).toEqual(['-b'])
  })

  it('scans a known change set\'s files for SAST and secrets, and only its changed lockfiles for SCA', () => {
    const exists = (file) => file !== 'src/gone.ts'
    const known = securityPieces(['src/a.ts', 'src/gone.ts', 'python/x/uv.lock'], {}, exists)
    expect(known.map((piece) => [piece.id, piece.args.slice(-4)])).toEqual([
      ['sast', ['scripts/semgrep-check.mjs', '--files', 'src/a.ts', 'python/x/uv.lock']],
      ['secrets', ['scripts/gitleaks-check.mjs', '--files', 'src/a.ts', 'python/x/uv.lock']],
      ['sca', ['--config', 'osv-scanner.toml', '-L', 'python/x/uv.lock']],
    ])
    expect(securityPieces(['src/a.ts'], {}, exists).map((piece) => piece.id)).toEqual(['sast', 'secrets'])
    expect(securityPieces(['src/gone.ts'], {}, exists)).toEqual([])
    const whole = (pieces) => pieces.map((piece) => [piece.id, piece.args.at(-1)])
    expect(whole(securityPieces(null))).toEqual([['sast', 'scripts/semgrep-check.mjs'], ['secrets', 'scripts/gitleaks-check.mjs'], ['sca', '.']])
    expect(whole(securityPieces(['src/a.ts'], { POUTINE_GATE_FULL: '1' }, exists))).toEqual(whole(securityPieces(null)))
  })

  it('starts tsc, the checks the fail-fast stage leaves, both lints and vitest, and leaves npm test serial', () => {
    const pieces = commitGatePieces('/tmp/poutine-gate-pieces')
    expect(pieces.map((piece) => piece.id)).toEqual(['tsc', 'checks', 'checks:docs', 'sast', 'secrets', 'sca', 'lint', 'lint:typechecked', 'vitest'])
    const checks = pieces.find((piece) => piece.id === 'checks')
    const docChecks = pieces.find((piece) => piece.id === 'checks:docs')
    expect(checks.inputs).toEqual(stepInputs.code)
    expect(docChecks.inputs).toEqual(stepInputs.all)
    expect(checks.args.join(' ')).not.toContain('generated:check')
    expect(checks.args.join(' ')).not.toContain('principles:check')
    expect(checks.args.join(' ')).toContain('native-logging:check-final')
    expect(checks.args.filter((arg) => arg.endsWith(':check') || arg.endsWith(':check-final'))).toHaveLength(4)
    expect(checks.args.join(' ')).toContain('shared-corpus:check')
    expect(docChecks.args.join(' ')).toContain('prose:check')
    const scripts = [...checks.args, ...docChecks.args].filter((arg) => arg.endsWith(':check') || arg.endsWith(':check-final'))
    expect(scripts).toHaveLength(5)
    const lint = pieces.find((piece) => piece.id === 'lint')
    expect(lint.args).toContain('--concurrency=3')
    expect(lint.args).toContain('--cache-strategy')
    expect(lint.args).toContain('node_modules/.cache/poutine-gate/eslint/')
    expect(vitestConfig.cacheDir).toBe('node_modules/.cache/poutine-gate/vite')
    const typed = pieces.find((piece) => piece.id === 'lint:typechecked')
    expect(typed.args).toContain('--concurrency=off')
    expect(typed.args.join(' ')).not.toContain('--cache ')
    const vitest = pieces.find((piece) => piece.id === 'vitest')
    const joined = vitest.args.join(' ')
    expect(vitest.failuresFirst).toBe(true)
    const shim = 'node_modules/' + '.bin/'
    expect(joined).toContain('node_modules/vitest/vitest.mjs run')
    expect(joined).not.toContain(shim)
    const testScript = packageJson.scripts.test
    expect(testScript).toContain('npm run generated:check && npm run principles:check')
    expect(testScript.endsWith('node node_modules/vitest/vitest.mjs run')).toBe(true)
    expect(testScript).not.toContain(shim)
    expect([packageJson.scripts.gate, packageJson.scripts['gate:quick']]).toEqual(['scripts/dev/node-pin.sh --run scripts/gate.mjs', 'scripts/dev/node-pin.sh --run scripts/gate.mjs --quick'])
  })

  it('skips the slow projects in both gates unless asked, then runs slow-bench last and on its own; npm test runs them all', () => {
    expect(benchProject).toBe(configBenchProject)
    const slowTests = slowTestsRequested({ flag: true, env: {} })
    const sources = ['src/services/readModel/listSqlExtensions.ts']
    const gates = (slow) => [
      commitGatePieces('/tmp/poutine-gate-pieces', slow ? { changed: null, scope: 'all', slowTests } : null),
      quickGatePieces('/tmp/poutine-gate-quick', sources, 3, { slow }),
    ]
    for (const pieces of gates(false)) {
      expect(pieces.find((piece) => piece.id === 'vitest').args).toContain('--project=!slow*')
      expect(pieces.map((piece) => piece.id)).not.toContain('vitest:bench')
    }
    const [commit, quick] = gates(true)
    for (const pieces of [commit, quick]) {
      const pool = pieces.find((piece) => piece.id === 'vitest')
      const bench = pieces.at(-1)
      expect(bench.id).toBe('vitest:bench')
      expect(bench.trail).toBe(true)
      expect(pieces.filter((piece) => piece.trail)).toEqual([bench])
      expect(pool.args).toContain('--project=!slow-bench')
      expect(pool.args).not.toContain('--project=!slow*')
      expect(bench.args).toContain('--project=slow-bench')
      expect(bench.args).toContain('--no-file-parallelism')
      expect(bench.args.join(' ')).toContain('vitest-bench.json')
      expect(bench.args.join(' ')).not.toContain('--maxWorkers=')
    }
    // The quick bench piece is `vitest related` over the same sources, so it runs a bench file only when it is related.
    const quickPool = quick.find((piece) => piece.id === 'vitest').args
    const quickBench = quick.at(-1).args
    expect(quickBench.slice(0, quickBench.indexOf('--project=slow-bench'))).toEqual(quickPool.slice(0, quickPool.indexOf('--project=!slow-bench')))
    expect(quickBench).toContain(sources[0])
    expect(commit.at(-1).args.join(' ')).toContain('node_modules/vitest/vitest.mjs run --project=slow-bench')
    expect(packageJson.scripts.test).not.toContain('--project')
  })

  it('starts the trail pieces only after every parallel piece has finished, one at a time', async () => {
    const dir = temp.make('poutine-gate-order-')
    try {
      const spans = {}
      const step = (id, ms, extra = {}) => ({
        id,
        ...extra,
        command: process.execPath,
        args: ['-e', `const s=Date.now();setTimeout(()=>console.log(JSON.stringify([s,Date.now()])),${ms})`],
        summarize: (result) => {
          expect(spans[id], `${id} ran once`).toBeUndefined()
          spans[id] = JSON.parse(result.stdout)
          return { counts: 'ok', failures: [] }
        },
      })
      const failed = await runCommitGate(dir, [step('bench', 10, { trail: true }), step('slow', 300), step('fast', 10), step('bench2', 10, { trail: true })])
      expect(failed).toBe(0)
      expect(spans.fast[0]).toBeLessThan(spans.slow[1])
      expect(spans.bench[0]).toBeGreaterThanOrEqual(spans.slow[1])
      expect(spans.bench[0]).toBeGreaterThanOrEqual(spans.fast[1])
      expect(spans.bench2[0]).toBeGreaterThanOrEqual(spans.bench[1])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  itOnOs(['darwin', 'linux'], 'process groups and pgrep are POSIX')('stops vitest and its children at the first failed fast check, and skips the trail', async () => {
    const dir = temp.make('poutine-gate-stop-')
    try {
      // A unique sleep length marks the grandchild, so pgrep finds it without reading a file.
      const marker = `31.${process.pid}`
      const ran = []
      const piece = (id, script, extra = {}) => ({
        id,
        ...extra,
        command: process.execPath,
        args: ['-e', script],
        summarize: (result) => {
          ran.push(id)
          return { counts: result.code === 0 ? 'ok' : undefined, failures: [] }
        },
      })
      const started = Date.now()
      const failed = await runCommitGate(dir, [
        piece('checks', ''),
        piece('fast', 'setTimeout(() => process.exit(1), 100)'),
        piece('vitest', `require('node:child_process').spawn('sleep', ['${marker}'], { stdio: 'ignore' }); setTimeout(() => {}, 30000)`, { slow: true }),
        piece('bench', '', { trail: true }),
      ])
      expect(failed).toBe(1)
      expect(Date.now() - started).toBeLessThan(10_000)
      expect(ran.sort()).toEqual(['checks', 'fast'])
      // The group is ended with SIGTERM; wait (bounded) until the grandchild is gone. `[s]leep` matches the
      // grandchild but not this loop's own shell, whose command line holds the pattern: macOS pgrep skips its
      // ancestors, Linux (procps) pgrep does not.
      execFileSync(shBin, ['-c', `while pgrep -f '[s]leep ${marker}' >/dev/null; do sleep 0.05; done`], { timeout: 5_000 })
      expect(spawnSync(pgrepBin, ['-f', `sleep ${marker}`]).status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('fails on an infrastructure exit (75) but still runs vitest and the trail, which a real failure skips', async () => {
    const dir = temp.make('poutine-gate-infra-')
    try {
      const run = async (code) => {
        const ran = []
        const piece = (id, script, extra = {}) => ({ id, ...extra, command: process.execPath, args: ['-e', script], summarize: () => (ran.push(id), { counts: 'ok', failures: [] }) })
        const failed = await runCommitGate(dir, [
          piece('sast', `setTimeout(() => process.exit(${code}), 100)`),
          piece('vitest', 'setTimeout(() => {}, 1500)', { slow: true }),
          piece('bench', '', { trail: true }),
        ])
        return { failed, ran: ran.sort() }
      }
      expect(await run(75)).toEqual({ failed: 1, ran: ['bench', 'sast', 'vitest'] })
      expect((await run(1)).ran).toEqual(['sast'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  it('starts the simulator build only after the swift piece has finished, and skips it when a fast check fails', async () => {
    const dir = temp.make('poutine-gate-sim-order-')
    try {
      const spans = {}
      const timed = (id, ms, code = 0) => ({
        id,
        command: process.execPath,
        args: ['-e', `const s=Date.now();setTimeout(()=>{console.log(JSON.stringify([s,Date.now()]));process.exit(${code})},${ms})`],
        summarize: (result) => { spans[id] = JSON.parse(result.stdout); return { counts: 'ok', failures: [] } },
      })
      const selection = { lint: true, packages: ['swift/PoutineSyncCore'], simulatorBuild: true }
      const withTimedSwift = (fastCode) => swiftPieces(selection, { platform: 'darwin' }).map((piece) => ({ ...piece, ...timed(piece.id, piece.id === 'swift' ? 300 : 10) }))
        .concat([{ ...timed('fast', 10, fastCode) }])
      expect(await runCommitGate(dir, withTimedSwift(0))).toBe(0)
      expect(spans['ios:simulator'][0]).toBeGreaterThanOrEqual(spans.swift[1])
      for (const key of Object.keys(spans)) delete spans[key]
      expect(await runCommitGate(dir, withTimedSwift(1))).toBeGreaterThan(0)
      expect(spans['ios:simulator']).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs the fail-fast checks at once and prints only the failing ones with their fixes', async () => {
    const dir = temp.make('poutine-gate-fail-fast-')
    const lines = []
    const check = (id, ms, outcome) => ({ id, fix: `fix ${id}`, exec: () => new Promise((done) => setTimeout(() => done(outcome), ms)) })
    const started = Date.now()
    const failed = await runFailFast(dir, [
      check('generated', 200, { ok: false, failures: ['npm run index-bundle:check: out of date'], fix: 'run `npm run index-bundle:generate` and stage the regenerated files' }),
      check('ratchets', 200, { ok: true, failures: [], warnings: ['ratchet `app-tsx-lines` rose 1 -> 2 in src/App.tsx: line 2 (size pin: warning only)'] }),
      check('trailers', 200, { ok: false, failures: ['this commit: Plan-Item: X is not a git trailer'] }),
      { id: 'guard-tests', fix: [], exec: async () => { throw new Error('vitest did not start') } },
    ], (line) => lines.push(line))
    expect(failed).toBe(3)
    expect(Date.now() - started).toBeLessThan(550)
    expect(lines).toContain('FAIL fail-fast: generated (0s)')
    expect(lines).toContain('  fix: run `npm run index-bundle:generate` and stage the regenerated files')
    expect(lines).toContain('  fix: fix trailers')
    expect(lines).toContain('  vitest did not start')
    expect(lines).toContain('gate: fail-fast: warning: ratchet `app-tsx-lines` rose 1 -> 2 in src/App.tsx: line 2 (size pin: warning only)')
    expect(lines.join('\n')).not.toContain('ratchets (')
    expect(lines.at(-1)).toMatch(/^gate: the fail-fast stage failed \(generated, trailers, guard-tests\) in 0s; tsc, lint, vitest, Swift and the simulator build did not start$/u)
    expect(readFileSync(join(dir, 'fail-fast.log'), 'utf8')).toBe(`${lines.join('\n')}\n`)
    lines.length = 0
    expect(await runFailFast(dir, [check('generated', 0, { ok: true, failures: [] }), check('trailers', 0, { ok: true, failures: [] })], (line) => lines.push(line))).toBe(0)
    expect(lines).toEqual(['PASS fail-fast         2 checks: generated, trailers (0s)'])
    // a failed fast check stops the slow one, which is listed, not reported as a failure
    lines.length = 0
    const slow = { id: 'guard-tests', slow: true, fix: [], exec: (signal) => new Promise((done) => {
      const timer = setTimeout(() => done({ ok: false, failures: ['ran to the end'] }), 5_000)
      signal.addEventListener('abort', () => { clearTimeout(timer); done({ ok: true, stopped: true, failures: [] }) })
    }) }
    const begun = Date.now()
    expect(await runFailFast(dir, [check('generated', 50, { ok: false, failures: ['stale'] }), slow], (line) => lines.push(line))).toBe(1)
    expect(Date.now() - begun).toBeLessThan(2_000)
    expect(lines.at(-1)).toContain('failed (generated)')
    expect(lines.at(-1)).toContain('; not run or stopped: guard-tests')
    // a failed first (in-process) check starts none of the others
    lines.length = 0
    const started2 = []
    const first = { ...check('trailers', 0, { ok: false, failures: ['this commit: Plan-Item: X is not a git trailer'] }), first: true }
    const later = { id: 'guard-tests', fix: [], exec: async () => { started2.push('guard-tests'); return { ok: true, failures: [] } } }
    expect(await runFailFast(dir, [first, later], (line) => lines.push(line))).toBe(1)
    expect(started2).toEqual([])
    expect(lines.at(-1)).toContain('did not start; not run or stopped: guard-tests')
  })

  it('refuses a gate on another node first, before anything else starts, and names the install and the npm script', async () => {
    const checks = failFastChecks('/tmp/poutine-gate-fail-fast', { files: [], base: 'HEAD' }, { node: () => ['this is node v26.13.0 at /opt/homebrew/bin/node'], trailers: async () => [] })
    const node = checks[0]
    expect([node.id, node.first, node.fix]).toEqual(['node', true, expect.stringContaining('`scripts/dev/node-pin.sh`')])
    expect(node.fix).toContain('`npm run gate`')
    expect(await node.exec()).toEqual({ ok: false, failures: ['this is node v26.13.0 at /opt/homebrew/bin/node'] })
    const dir = temp.make('poutine-gate-node-')
    const lines = []
    const later = { ...checks[1], first: false, exec: vi.fn(async () => ({ ok: true, failures: [] })) }
    expect(await runFailFast(dir, [node, later], (line) => lines.push(line))).toBe(1)
    expect(later.exec).not.toHaveBeenCalled()
    expect(lines.join('\n')).toContain('this is node v26.13.0')
  })

  it('fails the gate first, naming `npm ci`, when node_modules does not match package-lock.json', async () => {
    const checks = failFastChecks('/tmp/poutine-gate-fail-fast', { files: [], base: 'HEAD' }, { install: () => ['node_modules/smol-toml is installed at 1.6.1; package-lock.json wants 1.9.1'], trailers: async () => [] })
    const install = checks.find((check) => check.id === 'install')
    expect([install.first, install.fix]).toEqual([true, expect.stringContaining('`npm ci`')])
    expect(await install.exec()).toEqual({ ok: false, failures: ['node_modules/smol-toml is installed at 1.6.1; package-lock.json wants 1.9.1'] })
    expect(await failFastChecks('/tmp/poutine-gate-fail-fast', { files: [], base: 'HEAD' }, { install: () => [] }).find((check) => check.id === 'install').exec()).toEqual({ ok: true, failures: [] })
  })

  it('declares every fail-fast test file, check script and generated check once, and none runs again later in the gate', async () => {
    const files = failFastTests.map((entry) => entry.file)
    for (const file of ['src/domain/kindRegistryParity.test.ts', 'src/tests/principleRatchets.test.ts', 'src/tests/concernOwners.test.ts', 'src/services/readModel/noBroadScanGuards.test.ts', 'src/tests/listRowOwnerGuard.test.ts']) expect(files).toContain(file)
    for (const file of files) expect(existsSync(join(repoRoot, file)), file).toBe(true)
    const scripts = failFastScripts.map((entry) => entry.script)
    for (const script of scripts) expect(packageJson.scripts[script], script).toBeDefined()
    const checks = failFastChecks('/tmp/poutine-gate-fail-fast', { files: ['src/domain/fnv1a.ts', 'docs/x.md'], base: 'HEAD' })
    expect(checks.map((check) => check.id)).toEqual(['node', 'install', 'trailers', 'ratchets', 'generated', ...failFastScripts.map((entry) => entry.id), 'lint:typechecked', 'playwright-list', 'guard-tests'])
    expect(failFastChecks('/tmp/poutine-gate-fail-fast', { files: ['docs/x.md'], base: 'HEAD' }).map((check) => check.id)).not.toContain('lint:typechecked')
    const cssChecks = failFastChecks('/tmp/poutine-gate-fail-fast', { files: ['src/styles/accessibility.css'], base: 'HEAD' })
    expect(cssChecks.map((check) => check.id)).toContain('css-parse')
    expect(await cssChecks.find((check) => check.id === 'css-parse').exec()).toEqual({ ok: true, failures: [] })
    expect(checks.map((check) => check.id)).not.toContain('css-parse')
    for (const pieces of [commitGatePieces('/tmp/poutine-gate-pieces'), quickGatePieces('/tmp/poutine-gate-quick', ['src/domain/fnv1a.ts'], 1)]) {
      const args = pieces.flatMap((piece) => piece.args).join(' ')
      for (const script of [...scripts, 'generated:check']) expect(args).not.toContain(` ${script}`)
      expect(args).not.toContain('check-generated-artifacts')
      for (const file of files) expect(args).not.toContain(file)
    }
    const selection = withoutFailFastTests({ tests: ['src/a.test.ts', files[0]], files: [['src/a.test.ts', []], [files[0], null]] })
    expect(selection.tests).toEqual(['src/a.test.ts'])
    expect(selection.files).toEqual([['src/a.test.ts', []]])
    for (const script of ['index-bundle:check', 'learn:pack:check', 'config:check']) expect(generatedFix(script, packageJson.scripts)).toBe('run `npm run generated:fix` and stage the regenerated files')
    expect(generatedOutcome([{ script: 'rules:check', ok: false, tail: 'rules stale' }, { script: 'merge-bundle:check', ok: true, tail: '' }, { script: 'person-bundle:check', ok: false, tail: 'person stale' }])).toEqual({
      ok: false,
      failures: ['npm run rules:check: out of date', 'rules stale', 'npm run person-bundle:check: out of date', 'person stale'],
      fix: ['run `npm run generated:fix` (regenerates rules, person-bundle) and stage the files'],
    })
    expect(generatedOutcome([{ script: 'rules:check', ok: true, tail: '' }])).toEqual({ ok: true, failures: [] })
    const report = { testResults: [{ name: '/r/src/tests/principleRatchets.test.ts', status: 'failed', assertionResults: [{ status: 'failed', fullName: 'RAT-1 pins the measured bans', failureMessages: ['AssertionError: expected [ Array(1) ] to deeply equal []\n\n- Expected\n+ Received\n\n+   "raw-clock-reads rose 10 -> 11"\n    at /r/src/tests/principleRatchets.test.ts:2174:22'] }, { status: 'passed', fullName: 'ok' }] }] }
    const failureLines = vitestFailureLines(report, (path) => path.replace('/r/', ''))
    expect(failureLines).toEqual(['✘ src/tests/principleRatchets.test.ts > RAT-1 pins the measured bans', '  AssertionError: expected [ Array(1) ] to deeply equal []', '  - Expected', '  + Received', '  +   "raw-clock-reads rose 10 -> 11"'])
    expect(receivedDiffLines('- Expected\n+ Received\n\n- []\n+ [\n+   "RAT-1 strict ratchet `raw-clock-reads` rose to 459 (cap 458)",\n+ ]\n')).toEqual(['+   "RAT-1 strict ratchet `raw-clock-reads` rose to 459 (cap 458)",'])
    expect(testFixLines([files[0]])[0]).toContain(`rerun with \`npx vitest run ${files[0]}\``)
    const timedOut = { testResults: [{ name: '/r/src/tests/principleRatchets.test.ts', status: 'failed', assertionResults: [{ status: 'failed', fullName: 'RAT-1 pins the measured bans', duration: 51_049, failureMessages: ['Error: Test timed out in 30000ms.'] }] }] }
    expect(testFixLines(['src/tests/principleRatchets.test.ts'], timedOut, (path) => path.replace('/r/', ''))).toEqual(['src/tests/principleRatchets.test.ts > RAT-1 pins the measured bans timed out after 51 s (timeout 30 s): slow, not a failed check; make it wait on the event or do less, never raise the timeout or retry (docs/testing-strategy.md)'])
  })

  it('notes in a stopped step\'s log that the gate stopped it', async () => {
    const dir = temp.make('poutine-gate-stopnote-')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const piece = (id, code, args) => ({
        id, command: process.execPath, args, summarize: (result) => ({ counts: result.code === 0 ? 'ok' : undefined, failures: [] }),
      })
      const failed = await runCommitGate(dir, [piece('tsc', 1, ['-e', 'setTimeout(() => process.exit(1), 300)']), { ...piece('swift', 0, ['-e', 'setTimeout(() => {}, 60000)']), slow: true }])
      expect(failed).toBe(1)
      expect(readFileSync(join(dir, 'swift.log'), 'utf8')).toContain('[gate] stopped by the gate')
      expect(existsSync(join(dir, 'tsc.log')) ? readFileSync(join(dir, 'tsc.log'), 'utf8') : '').not.toContain('[gate] stopped')
    } finally {
      log.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not run a piece whose inputs match a recorded pass, and records the pieces that pass', async () => {
    const dir = temp.make('poutine-gate-reuse-')
    const lines = []
    const log = vi.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)) })
    try {
      const ran = []
      const recorded = []
      const piece = (id, code, extra = {}) => ({
        id, inputs: ['.'], ...extra, command: process.execPath, args: ['-e', `process.exit(${code})`],
        summarize: (result) => { ran.push(id); return { counts: result.code === 0 ? 'ok' : undefined, failures: [] } },
      })
      const passes = {
        keyFor: (item) => (item.inputs ? `key-${item.id}` : null),
        lookup: (item, key) => (item.id === 'swift' && key === 'key-swift' ? { key: 'abcdef0123456789', at: '2026-10-24T21:05:00.000Z' } : null),
        record: (item, key) => { recorded.push([item.id, key]) },
      }
      const failed = await runCommitGate(dir, [piece('checks', 0), piece('swift', 1, { slow: true }), piece('tsc', 0), piece('vitest', 1, { slow: true }), piece('bench', 0, { inputs: undefined, trail: true })], { passes })
      expect(failed).toBe(1)
      expect(ran.sort()).toEqual(['checks', 'tsc', 'vitest'])
      expect(lines).toContain('PASS swift              unchanged since 2026-10-24 21:05 UTC (abcdef0123)')
      expect(lines).not.toContain('started swift')
      expect(recorded).toEqual([['checks', 'key-checks'], ['tsc', 'key-tsc']])
    } finally {
      log.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs every bench file for a whole-suite run, else only related ones', () => {
    expect(fullBenchArgs(null).slice(-1)).toEqual(['run'])
    expect(fullBenchArgs({ ...relatedPlan(['package.json']), scope: 'all' }).slice(-1)).toEqual(['run'])
    expect(fullBenchArgs(relatedPlan(['src/domain/note.ts', 'docs/x.md'])).slice(2, 5)).toEqual(['related', '--run', '--passWithNoTests'])
    const piece = commitGatePieces('/tmp/poutine-gate-bench', relatedPlan(['src/domain/note.ts'], { slowTests: slowTestsRequested({ flag: true }) })).at(-1)
    expect(piece.id).toBe('vitest:bench')
    expect(piece.failuresFirst).toBeUndefined()
    expect(commitGatePieces('/tmp/poutine-gate-bench', relatedPlan(['src/domain/note.ts'])).find((item) => item.id === 'vitest').failuresFirst).toBe(true)
    expect(piece.args.join(' ')).toContain('related --run --passWithNoTests src/domain/note.ts')
  })

  it('runs the whole vitest suite on a Done commit only when the change can affect every test', () => {
    expect(fullVitestScope(['src/domain/note.ts'], 4, {})).toEqual({ scope: 'related', reason: '4 related test files' })
    expect(fullVitestScope(['src/domain/note.ts', 'package-lock.json'], 4, {})).toEqual({ scope: 'all', reason: 'package-lock.json can affect every test' })
    expect(fullVitestScope(null, null, {}).reason).toContain('change set unknown')
    expect(fullVitestScope(['src/domain/note.ts'], 4, { POUTINE_GATE_FULL: '1' })).toEqual({ scope: 'all', reason: 'POUTINE_GATE_FULL=1' })
    // A wide related set stays a related run: the merge batch gate runs the whole suite.
    expect(fullVitestScope(['src/domain/note.ts'], 1000, {})).toEqual({ scope: 'related', reason: '1000 related test files' })
    expect(fullVitestScope(['src/domain/note.ts'], null, {}).scope).toBe('all')
    const vitestArgs = (plan) => commitGatePieces('/tmp/poutine-gate-scope', plan).find((piece) => piece.id === 'vitest').args.join(' ')
    expect(vitestArgs(null)).toContain('node_modules/vitest/vitest.mjs run --project=!slow*')
    const related = vitestArgs(relatedPlan(['src/domain/note.ts'], { relatedCount: 4, pathTests: ['src/styles/cssOwnership.test.ts'] }))
    expect(related).toContain('vitest.mjs related --run --passWithNoTests src/domain/note.ts')
    for (const guard of ['scripts/check-principles.test.mjs', 'src/styles/cssOwnership.test.ts']) expect(related).toContain(guard)
    // the repo-wide guards ran in the fail-fast stage
    for (const guard of ['src/tests/principleRatchets.test.ts', 'src/tests/concernOwners.test.ts', 'src/tests/noCompat.test.ts']) expect(related).not.toContain(guard)
    expect(related).not.toContain('vitest.mjs run')
    expect(fullModeLine({ ...relatedPlan(['a.css'], { relatedCount: 2, pathTests: ['x.test.ts'] }) })).toBe('full: vitest related, 2 related test files, 1 named by path')
    expect(fullModeLine({ scope: 'all', reason: 'POUTINE_GATE_FULL=1' })).toBe('full: whole vitest suite: POUTINE_GATE_FULL=1')
  })

  it('selects the test files within two imports of a change, with their imports, plus the extras keyed on the whole tree', () => {
    // a.ts <- b.ts <- c.ts <- d.ts; each x.test.ts imports x.ts; guard.test.ts imports nothing
    const imports = new Map([
      ['src/b.ts', ['src/a.ts']], ['src/c.ts', ['src/b.ts']], ['src/d.ts', ['src/c.ts']],
      ...['a', 'b', 'c', 'd'].map((name) => [`src/${name}.test.ts`, [`src/${name}.ts`]]), ['src/guard.test.ts', []],
    ])
    const graph = { tests: ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'src/d.test.ts', 'src/guard.test.ts'], imports }
    const extras = []
    const selection = boundedSelection(graph, ['src/a.ts'], (count) => { extras.push(count); return ['src/guard.test.ts', 'src/missing.test.ts'] })
    expect(relatedImportDepth).toBe(2)
    expect(extras).toEqual([2])
    expect(selection.tests).toEqual(['src/a.test.ts', 'src/b.test.ts', 'src/guard.test.ts'])
    expect(selection.files).toEqual([['src/a.test.ts', ['src/a.test.ts', 'src/a.ts']], ['src/b.test.ts', ['src/a.ts', 'src/b.test.ts', 'src/b.ts']], ['src/guard.test.ts', null]])
    expect([selection.related, selection.transitive, selection.suite]).toEqual([2, 4, 5])
    expect(boundedSelection(graph, ['src/a.test.ts'], () => []).tests).toEqual(['src/a.test.ts'])
    expect(boundedSelection(graph, ['src/a.ts'], () => [], 3).tests).toHaveLength(3)
    const reused = withTestFileReuse(selection, { testFileKeys: () => new Map([['src/a.test.ts', 'k1'], ['src/b.test.ts', 'k2']]), findTestFiles: () => new Map([['src/a.test.ts', {}], ['src/b.test.ts', {}]]) }, '--project=!slow*', ['src/b.test.ts'])
    expect(reused.run).toEqual(['src/b.test.ts', 'src/guard.test.ts'])
    expect(vitestCountLine(reused)).toBe('vitest related 3 (2 within 2 imports, 4 transitive), reused 1, ran 2')
    expect(vitestCountLine(null)).toBe('vitest whole suite, reused 0')
  })

  it('selects the whole suite for per-file reuse, runs every file when the full run is due, and stamps and clears the pass store', () => {
    const graph = { tests: ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts'], imports: new Map([['src/a.test.ts', ['src/a.ts']], ['src/b.test.ts', []], ['src/c.test.ts', []]]) }
    const store = (due) => ({ fullRunDue: () => due, testFileKeys: (_id, files) => new Map(files.map(([test]) => [test, `k-${test}`])), findTestFiles: (_id, keys) => new Map([...keys.keys()].filter((test) => test !== 'src/b.test.ts').map((test) => [test, {}])) })
    const fresh = wholeSuiteSelection(graph, store(false), '--project=!slow*', ['src/c.test.ts'])
    expect([fresh.run, fresh.whole, vitestCountLine(fresh)]).toEqual([['src/b.test.ts', 'src/c.test.ts'], true, 'vitest whole suite 3, reused 1, ran 2'])
    const due = wholeSuiteSelection(graph, store(true), '--project=!slow*')
    expect([due.run.length, due.reused.size]).toEqual([3, 0])
    const calls = []
    const passes = { clearTestFiles: () => calls.push('clear'), recordTestFiles: (_id, _keys, passed) => calls.push(`record ${passed.join()}`), noteFullRun: () => calls.push('stamp') }
    recordTestFileOutcome(passes, { id: 'vitest', testFiles: due }, ['src/a.test.ts'], { result: { code: 0 } })
    recordTestFileOutcome(passes, { id: 'vitest', testFiles: fresh }, ['src/a.test.ts'], { result: { code: 0 } })
    recordTestFileOutcome(passes, { id: 'vitest', testFiles: due }, ['src/b.test.ts'], { result: { code: 1 } })
    expect(calls).toEqual(['record src/a.test.ts', 'stamp', 'record src/a.test.ts', 'clear', 'record src/b.test.ts'])
  })

  it('records as passed the files whose last run in any of the piece\'s result streams passed and that the outcome does not blame', () => {
    const logDir = temp.make('poutine-gate-passed-')
    const stream = (name, ends) => writeFileSync(join(logDir, `${name}-progress.jsonl`), ends.map(([file, state]) => JSON.stringify({ event: 'end', at: 1, file, state })).join('\n'))
    stream('vitest-failed-first', [['a.test.ts', 'passed'], ['g.test.ts', 'passed']])
    stream('vitest-rerun', [['g.test.ts', 'failed']])
    stream('vitest', [['b.test.ts', 'passed'], ['c.test.ts', 'failed'], ['d.test.ts', 'passed'], ['e.test.ts', 'skipped']])
    stream('vitest-bench', [['f.test.ts', 'passed']])
    const piece = { id: 'vitest' }
    expect(passedTestFiles(logDir, piece, { result: { code: 0 }, failedFiles: [] }).sort()).toEqual(['a.test.ts', 'b.test.ts', 'd.test.ts'])
    expect(passedTestFiles(logDir, piece, { result: { code: 1 }, failedFiles: ['d.test.ts'] }).sort()).toEqual(['a.test.ts', 'b.test.ts'])
    expect(passedTestFiles(logDir, piece, { result: { code: 1 }, failedFiles: [] })).toEqual([])
    expect(passedTestFiles(logDir, piece, { skipped: true })).toHaveLength(3)
  })

  it('runs only the selected test files a quick or full related run did not reuse, and nothing when it reused them all', async () => {
    const plain = quickGatePieces('/tmp/poutine-gate-quick', ['src/domain/note.ts'], 1).find((piece) => piece.id === 'vitest')
    expect(plain.inputs).toEqual(expect.any(Array))
    expect(plain.testFiles).toBeUndefined()
    const selection = { tests: ['src/domain/note.test.ts', 'src/x.test.ts'], run: ['src/x.test.ts'], reused: new Map([['src/domain/note.test.ts', {}]]), keys: new Map() }
    const pieces = [
      quickGatePieces('/tmp/poutine-gate-quick', ['src/domain/note.ts'], 1, { selection }).find((piece) => piece.id === 'vitest'),
      commitGatePieces('/tmp/poutine-gate-pieces', { ...relatedPlan(['src/domain/note.ts']), selection }).find((piece) => piece.id === 'vitest'),
    ]
    for (const keyed of pieces) {
      expect(keyed.inputs).toBeUndefined()
      expect(keyed.testFiles).toBe(selection)
      expect(keyed.args.join(' ')).toContain('vitest.mjs run src/x.test.ts --project=!slow*')
      expect(keyed.args).not.toContain('src/domain/note.test.ts')
    }
    const lines = []
    const log = vi.spyOn(console, 'log').mockImplementation((line) => lines.push(line))
    try {
      const all = { ...pieces[0], testFiles: { ...selection, run: [] } }
      expect(await runCommitGate('/tmp/poutine-gate-quick', [all])).toBe(0)
    } finally {
      log.mockRestore()
    }
    expect(lines.join('\n')).toMatch(/PASS vitest +all 2 selected test files unchanged since their passes/u)
  })

  it('passes a quick gate whose vitest selection is only slow files without running them', async () => {
    // vitest run of these files with --project=!slow* exits 1: "No test files found".
    const files = [
      'electron/agentRunKill.chaos.test.ts',
      'electron/gitIndexLockRecovery.test.ts',
      'electron/rendererCrash.chaos.test.ts',
      'src/domain/objectMergeClockSkew.chaos.test.ts',
      'src/domain/tomlReader.load.test.ts',
    ]
    const slowNames = new Set(slowVitestFiles.map((entry) => entry.file))
    for (const file of files) expect(slowNames.has(file)).toBe(true)
    const selection = { tests: [...files], run: [...files], reused: new Map(), keys: new Map(), related: files.length, depth: 2, transitive: files.length, suite: files.length }
    const quick = (slow) => quickGatePieces('/tmp/poutine-gate-flake-as', ['src/domain/note.ts'], files.length, { selection, slow }).find((piece) => piece.id === 'vitest')
    const commit = (slow) => commitGatePieces('/tmp/poutine-gate-flake-as', { ...relatedPlan(['src/domain/note.ts'], { slowTests: { slow, reason: 'test' } }), selection }).find((piece) => piece.id === 'vitest')
    for (const piece of [quick(false), commit(false)]) {
      expect(piece.passWithoutRun).toBe(`${files.length} slow test files not run`)
      expect(piece.testFiles.run).toEqual([])
      expect(piece.testFiles.tests).toEqual([])
      expect(piece.args).toContain('--project=!slow*')
      for (const file of files) expect(piece.args).not.toContain(file)
    }
    const lines = []
    const log = vi.spyOn(console, 'log').mockImplementation((line) => lines.push(String(line)))
    try {
      expect(await runCommitGate('/tmp/poutine-gate-flake-as', [quick(false)])).toBe(0)
      expect(await runCommitGate('/tmp/poutine-gate-flake-as', [commit(false)])).toBe(0)
    } finally {
      log.mockRestore()
    }
    const text = lines.join('\n')
    expect(text).toContain(`PASS ${'vitest'.padEnd(18)} ${files.length} slow test files not run`)
    expect(text).not.toContain('started vitest')
    expect(text).not.toContain('No test files found')
    for (const piece of [quick(true), commit(true)]) {
      expect(piece.passWithoutRun).toBeUndefined()
      expect(piece.args).toContain('--project=!slow-bench')
      expect(piece.args).not.toContain('--project=!slow*')
      for (const file of files) expect(piece.args).toContain(file)
    }
    const mixed = { tests: ['src/domain/note.test.ts', files[0]], run: ['src/domain/note.test.ts', files[0]], reused: new Map(), keys: new Map() }
    const mixedPiece = quickGatePieces('/tmp/poutine-gate-flake-as', ['src/domain/note.ts'], 2, { selection: mixed }).find((piece) => piece.id === 'vitest')
    expect(mixedPiece.passWithoutRun).toBeUndefined()
    expect(mixedPiece.args).toContain('src/domain/note.test.ts')
    expect(mixedPiece.args).not.toContain(files[0])
    expect(mixedPiece.args).toContain('--project=!slow*')
  })

  it.each([
    ['config/ratchet-policy.json', 'src/tests/principleRatchets.test.ts'],
    ['config/principle-ratchets.json', 'src/tests/kindBranchGuard.test.ts'],
    ['config/allowed-fixture-terms.json', 'scripts/audit-fixture-names.test.mjs'],
    ['config/ios-index-performance-targets.json', 'scripts/ios-index-probe.test.mjs'],
    ['eslint.ignores.js', 'src/tests/guardsAreLive.test.ts'],
    ['vitest.perf.config.ts', 'tests/support/worktreePort.test.ts'],
    ['scripts/heavy-run.sh', 'scripts/heavy-run.test.mjs'],
    ['tsconfig.playwright.json', null],
    ['vitest.mutation.config.ts', null],
    ['src/test/setup.test.ts', null],
  ])('runs only the tests that read %s (%s), not the whole suite', (file, reader) => {
    expect(fullVitestScope([file], 0, {}).scope).toBe('related')
    expect(wholeSuiteFile([file])).toBeUndefined()
    if (reader) expect(quickExtraTests([file], 0)).toContain(reader)
    else expect(quickExtraTests([file], 0)).toEqual([])
  })

  it.each(['package-lock.json', 'vitest.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json', 'src/test/setup.ts', 'src/test/domSetup.ts', 'src/test/logIsolation.ts', 'config/new-policy.json', 'vitest.new.config.ts', 'tsconfig.new.json', 'eslint.new.config.js'])('keeps %s a whole-suite trigger', (file) => {
    expect(fullVitestScope(['src/domain/note.ts', file], 4, {})).toEqual({ scope: 'all', reason: `${file} can affect every test` })
  })

  it('widens on package.json only when the key diff says so', () => {
    expect(fullVitestScope(['src/domain/note.ts', 'package.json'], 4, {}, () => true)).toEqual({ scope: 'all', reason: 'package.json can affect every test' })
    expect(fullVitestScope(['src/domain/note.ts', 'package.json'], 4, {}, () => false)).toEqual({ scope: 'related', reason: '4 related test files' })
    expect(wholeSuiteFile(['package.json'], () => false)).toBeUndefined()
  })

  it('maps every tracked config file, ESLint config, vitest config and tsconfig to the tests that read it, or keeps it whole-suite', () => {
    const tracked = splitLines(execFileSync(gitBin, ['ls-files', 'config', 'eslint*.js', 'vitest*.config.*', 'tsconfig*.json'], { encoding: 'utf8' })).filter(Boolean)
    const wholeSuite = ['vitest.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json']
    const unmapped = tracked.filter((file) => !wholeSuite.includes(file) && scopedTestsFor(file) === null)
    expect(unmapped, 'add each file to scopedFiles in scripts/gate.mjs with the tests that read it').toEqual([])
    const missing = tracked.flatMap((file) => scopedTestsFor(file) ?? []).filter((test) => !existsSync(test))
    expect(missing, 'a test scopedFiles maps to is gone').toEqual([])
  })

  it('plans the whole suite and no Swift pieces for an unknown change set or POUTINE_GATE_FULL=1', async () => {
    const unknown = await commitPlan(null, {})
    expect(unknown).toMatchObject({ scope: 'all', swift: null, slowTests: { slow: false } })
    expect((await commitPlan(null, {}, true)).slowTests).toEqual({ slow: true, reason: '--slow' })
    expect(commitGatePieces('/tmp/poutine-gate-plan', unknown).map((piece) => piece.id)).not.toContain('swift')
    expect(swiftModeLine(null)).toContain('change set unknown')
    const forced = await commitPlan(['package.json'], { POUTINE_GATE_FULL: '1' })
    expect(forced).toMatchObject({ scope: 'all', reason: 'POUTINE_GATE_FULL=1', relatedCount: null, slowTests: { slow: true } })
    expect((await commitPlan(null, { POUTINE_GATE_SLOW: '1' })).slowTests).toEqual({ slow: true, reason: 'POUTINE_GATE_SLOW=1' })
    const global = await commitPlan(['package-lock.json'], {})
    expect(global).toMatchObject({ scope: 'all', reason: 'package-lock.json can affect every test' })
  })

  it('selects a related run from the import graph vitest walks, each file keyed on its transitive imports', async () => {
    const plan = await commitPlan(['scripts/lib/gatePasses.mjs'], {})
    expect(plan.scope).toBe('related')
    const files = new Map(plan.selection.files)
    const byImport = [...files].filter(([, imports]) => imports)
    expect(byImport.length).toBeGreaterThan(0)
    for (const [test, imports] of byImport) expect(imports, test).toEqual(expect.arrayContaining([test, 'scripts/lib/gatePasses.mjs', 'electron/atomicWrite.ts']))
    // chosen because they name the changed path or guard the repo: keyed on the whole tree
    expect(files.get('scripts/lib/gatePasses.test.mjs')).toBeNull()
    // the fail-fast stage ran the repo-wide guards
    expect(files.has('src/tests/principleRatchets.test.ts')).toBe(false)
    expect(plan.selection.related).toBeLessThanOrEqual(plan.selection.transitive)
    const vitest = commitGatePieces('/tmp/poutine-gate-plan', plan).find((piece) => piece.id === 'vitest')
    expect(vitest.inputs).toBeUndefined()
    expect(vitest.args).toEqual(expect.arrayContaining(plan.selection.run))
  }, 60_000)

  it('selects the tests that name a changed non-code file by repo path or by path relative to the test', async () => {
    expect(testNamesPath("const name = 'src/styles/sync.css'", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(true)
    expect(testNamesPath("join(root, '/src/styles/sync.css')", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(true)
    expect(testNamesPath("new URL('../styles/sync.css', import.meta.url)", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(true)
    expect(testNamesPath("new URL('./sync.css', import.meta.url)", 'src/styles/a.test.ts', 'src/styles/sync.css')).toBe(true)
    expect(testNamesPath("'src/styles/sync.css.map'", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(false)
    expect(testNamesPath("'src/styles/async.css'", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(false)
    expect(testNamesPath("'../other/sync.css'", 'src/styles/a.test.ts', 'src/styles/sync.css')).toBe(false)
    expect(testNamesPath("'../../styles/sync.css'", 'src/tests/a.test.ts', 'src/styles/sync.css')).toBe(false)
    const cssTests = await pathMatchedTests(['src/styles/sync.css'])
    expect(cssTests).toContain('src/styles/cssOwnership.test.ts')
    expect(cssTests).not.toContain('src/tests/ios-key-commands-guard.test.ts')
    // A source file a guard reads by path (electron/main.ts) or allowlists; an old path that moved.
    expect(await pathMatchedTests(['electron/main.ts'])).toContain('electron/transcriptOptions.test.ts')
    expect(await pathMatchedTests(['electron/repoWriteLock.ts'])).not.toContain('electron/transcriptOptions.test.ts')
    // A test that walks a directory runs for any change under it: a moved electron file, src/config JSON.
    // A new file no test names (item 10's moved koffi require, a new src/config JSON).
    expect(await pathMatchedTests(['electron/aNewNativeModule.ts'])).toContain('src/tests/optionalStartupImports.test.ts')
    expect(await pathMatchedTests(['src/config/aNewCatalog.json'])).toContain('src/tests/object-id-canonicalization-guards.test.ts')
    expect(await pathMatchedTests(['docs/technical-guide.md'])).not.toContain('src/tests/optionalStartupImports.test.ts')
    // A computed last segment under a literal directory, not a walk and not the file's own name.
    expect(await pathMatchedTests(['src/services/readModel/aNewFile.ts'])).toContain('src/services/readModel/noBroadScanGuards.test.ts')
    expect(await pathMatchedTests([])).toEqual([])
    expect(await pathMatchedTests(['shared/contracts/merge/files.json'])).toContain('src/domain/objectMergeContract.test.ts')
    const quick = quickGatePieces('/tmp/poutine-gate-quick', ['src/styles/sync.css'], 0, { pathTests: cssTests })
    expect(quick.find((piece) => piece.id === 'vitest').args).toContain('src/styles/cssOwnership.test.ts')
  })

  it('finds the main checkout from the git common dir', async () => {
    expect(mainCheckoutFromCommonDir('/Users/example/poutine/.git')).toBe('/Users/example/poutine')
    expect(mainCheckoutFromCommonDir('/srv/poutine.git')).toBeNull()
    const main = await mainCheckout()
    expect(main && existsSync(join(main, '.git'))).toBe(true)
  })

  it('runs the steps one at a time on a machine short of memory', async () => {
    const lines = []
    expect(gateRunsOneAtATime(concurrentGateBytes - 1, (line) => lines.push(line))).toBe(true)
    expect(gateRunsOneAtATime(concurrentGateBytes, (line) => lines.push(line))).toBe(false)
    expect(lines).toEqual(['gate: 16.0 GiB of memory: the steps run one at a time'])
    const dir = temp.make('poutine-gate-in-turn-')
    const spans = {}
    const step = (id, code = 0, extra = {}) => ({
      id,
      command: process.execPath,
      args: ['-e', `const s=Date.now();setTimeout(()=>{console.log(JSON.stringify([s,Date.now()]));process.exit(${code})},100)`],
      summarize: (result) => { spans[id] = JSON.parse(result.stdout); return { counts: 'ok', failures: [] } },
      ...extra,
    })
    expect(await runCommitGate(dir, [step('slow', 0, { slow: true }), step('first'), step('second')], { oneAtATime: true })).toBe(0)
    expect(spans.second[0]).toBeGreaterThanOrEqual(spans.first[1])
    expect(spans.slow[0]).toBeGreaterThanOrEqual(spans.second[1])
    for (const key of Object.keys(spans)) delete spans[key]
    expect(await runCommitGate(dir, [step('slow', 0, { slow: true }), step('failing', 1)], { oneAtATime: true })).toBe(1)
    expect(Object.keys(spans)).toEqual(['failing'])
  })

  it('adds the Swift pieces only for the packages a change can affect', async () => {
    const ids = (selection) => swiftPieces(selection, { platform: 'darwin' }).map((piece) => piece.id)
    const jsOnly = await swiftSelectionFor(['src/domain/note.ts', 'package.json'])
    expect(ids(jsOnly)).toEqual([])
    expect(ids(await swiftSelectionFor(['docs/technical-guide.md']))).toEqual([])
    const sync = await swiftSelectionFor(['swift/PoutineSyncCore/Sources/PoutineSyncCore/VaultIdentity.swift'])
    expect(sync.packages).toEqual(['swift/PoutineSyncCore', 'swift/PoutineGitCore', 'swift/PoutineIndexCore', 'ios/PoutineMobileCore', 'ios/PoutineWatchCore', 'mac/BluetoothSyncHelper'])
    const pieces = swiftPieces(sync, { platform: 'darwin', cacheDir: '/cache/gate', mainRoot: '/repo/main' })
    expect(pieces.map((piece) => piece.id)).toEqual(['swift', 'ios:simulator'])
    // GH10: 12 parallel workers only on an opted-in full run with the slow tests.
    const swiftArgs = (options) => swiftPieces(sync, { platform: 'darwin', cacheDir: '/cache/gate', ...options })[0].args
    expect(swiftArgs({})).not.toContain('--parallel')
    expect(swiftArgs({ slow: true })).not.toContain('--parallel')
    expect(swiftArgs({ slow: true, parallel: true })).toContain('--parallel')
    expect(swiftArgs({ slow: true, parallel: true })).not.toContain('--skip-slow')
    expect(pieces.every(isHeavy)).toBe(true)
    expect([pieces[0].slow, pieces[1].trail]).toEqual([true, true])
    expect(heavyArgs(pieces[0]).slice(1)).toEqual(['scripts/run-swift-tests.mjs', '--packages', sync.packages.join(','), '--scratch-root', join('/cache/gate', 'swift-build'), '--skip-slow'])
    expect(swiftPieces(sync, { platform: 'darwin', slow: true })[0].args).not.toContain('--skip-slow')
    expect(heavyArgs(pieces[1]).slice(0, 3)).toEqual(['lockf', '-k', join('/cache/gate', 'simulator-build-check.lock')])
    expect(heavyArgs(pieces[1]).slice(4)).toEqual(['scripts/mobile-simulator-build-check.mjs', '--offline', '--derived-data', join('/cache/gate', 'simulator-build-check'), '--vendor-cache-root', '/repo/main', ...(sync.uiTestBuild ? ['--ui-tests'] : [])])
    const noUiTests = swiftPieces({ lint: false, packages: [], simulatorBuild: true, uiTestBuild: false }, { platform: 'darwin', cacheDir: '/cache/gate', mainRoot: '/repo/main' })
    expect(noUiTests[0].args).not.toContain('--ui-tests')
    expect(swiftPieces({ lint: false, packages: [], simulatorBuild: true, uiTestBuild: true }, { platform: 'darwin', cacheDir: '/cache/gate' })[0].args).toContain('--ui-tests')
    expect(swiftPieces(sync, { platform: 'darwin' })[0].args).toContain(join(gateCacheDir(), 'swift-build'))
    expect(swiftPieces(sync, { platform: 'darwin' })[1].args).not.toContain('--vendor-cache-root')
    const helper = await swiftSelectionFor(['mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/HelperProtocol.swift'])
    expect(helper).toMatchObject({ packages: ['mac/BluetoothSyncHelper'], simulatorBuild: false })
    // Shared vectors a test joins at run time select the packages that read them (12.2's queue vector,
    // a three-piece join), and a cut into short pieces never matches a source comment.
    expect((await swiftSelectionFor(['shared/contracts/vault-write-queue/cases.json'])).packages).toEqual(['ios/PoutineMobileCore'])
    expect((await swiftSelectionFor(['shared/contracts/person/directory-url-policy.json'])).packages).toEqual(['swift/PoutineSyncCore'])
    expect(await swiftPathMentions('shared/contracts/merge/cases.json')).not.toContain('ios/PoutineMobileCore')
    const merge = await swiftSelectionFor(['shared/contracts/merge/files.json'])
    expect(merge).toMatchObject({ lint: false, packages: ['swift/PoutineGitCore'], simulatorBuild: false })
    expect(swiftPieces(merge, { platform: 'darwin' })[0].args).toContain('--no-lint')
    const plugins = await swiftSelectionFor(['ios/PoutinePlugins/Sources/PoutinePlugins/PoutineLanSyncPlugin.swift'])
    expect(plugins).toMatchObject({ lint: true, packages: [], simulatorBuild: true })
    const slowTests = slowTestsRequested({ flag: true })
    for (const pieceList of [commitGatePieces('/tmp/poutine-gate-swift', { ...relatedPlan(['x.swift'], { swift: sync, slowTests }), platform: 'darwin' }), quickGatePieces('/tmp/poutine-gate-swift', ['x.swift'], 1, { platform: 'darwin', swift: sync, slow: true })]) {
      expect(pieceList.map((piece) => piece.id)).toEqual(expect.arrayContaining(['swift', 'ios:simulator']))
      // The simulator build runs after the pool (swift included), one at a time, before the bench step.
      expect(pieceList.filter((piece) => piece.trail).map((piece) => piece.id)).toEqual(['ios:simulator', 'vitest:bench'])
      expect(pieceList.find((piece) => piece.id === 'swift').trail).toBeUndefined()
    }
  })

  it('reads the staged change set only from the hook snapshot commit', async () => {
    const repo = temp.make('poutine-gate-snap-')
    const git = (...args) => spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } })
    try {
      git('init', '-q')
      writeFileSync(join(repo, 'a.ts'), 'a\n')
      git('add', '.'); git('commit', '-q', '-m', 'base')
      writeFileSync(join(repo, 'b.ts'), 'b\n')
      git('add', '.'); git('commit', '-q', '-m', 'an ordinary commit')
      expect(await snapshotChangedFiles(repo)).toBeNull()
      writeFileSync(join(repo, 'c.ts'), 'c\n')
      git('add', '.'); git('commit', '-q', '-m', 'staged snapshot for the commit gate (not a branch commit)')
      expect(await snapshotChangedFiles(repo)).toEqual(['c.ts'])
      // A move lists the old path too, so a test that allowlists it runs.
      git('mv', 'a.ts', 'moved.ts')
      git('commit', '-q', '-m', 'staged snapshot for the commit gate (not a branch commit)')
      expect(await snapshotChangedFiles(repo)).toEqual(['a.ts', 'moved.ts'])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('skips only the hook snapshot tip when checking a snapshot file change for its trailer', async () => {
    const repo = temp.make('poutine-gate-snaptrail-')
    const file = 'shared/contracts/merge/engine-hashes.json'
    const git = (...args) => spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } })
    const change = (text, subject) => {
      mkdirSync(join(repo, 'shared/contracts/merge'), { recursive: true })
      writeFileSync(join(repo, file), text)
      git('add', '.'); git('commit', '-q', '-m', subject)
      rmSync(join(repo, '.git', 'COMMIT_EDITMSG'), { force: true })
    }
    try {
      git('init', '-q', '-b', 'base')
      change('0\n', 'base')
      git('checkout', '-q', '-b', 'work')
      change('1\n', 'staged snapshot for the commit gate (not a branch commit)')
      change('2\n', 'a real commit')
      // The snapshot-subject commit further back is a real branch commit here: refused along with the real one.
      expect(await planTrailerProblems(repo, {}, 'base')).toHaveLength(2)
      git('reset', '-q', '--hard', 'base')
      change('3\n', 'staged snapshot for the commit gate (not a branch commit)')
      expect(await planTrailerProblems(repo, {}, 'base')).toEqual([])
      git('reset', '-q', '--hard', 'base')
      change('4\n', 'a real commit without the trailer')
      expect((await planTrailerProblems(repo, {}, 'base')).join('\n')).toContain('changed without a "Snapshot-Change')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('exits 64 when --quick is given no files', () => {
    const result = spawnSync(process.execPath, ['scripts/gate.mjs', '--quick'], { encoding: 'utf8' })
    expect(result.status).toBe(64)
    expect(result.stderr).toContain('--quick needs the staged files')
  })

  it('runs the full commit gate when a global file changed, and never for a wide related set', () => {
    expect(quickDecision(['electron/logger.ts'])).toEqual({ mode: 'quick', reason: '' })
    expect(quickDecision(['package-lock.json']).mode).toBe('full')
    expect(quickDecision(['config/x.json']).reason).toContain('config/x.json can affect every test')
    expect(quickDecision(['eslint.config.js']).reason).toBe('eslint.config.js can affect the lint of every file')
    expect(quickDecision(['config/allowed-fixture-terms.json']).mode).toBe('quick')
    expect(quickDecision(['scripts/heavy-run.sh']).mode).toBe('quick')
  })

  it('quick pieces lint the staged sources; the checks, typed lint and ratchet tests ran in the fail-fast stage', () => {
    // A batch gate runs these tests with POUTINE_GATE_FULL=1, which would widen the security scans to the whole tree.
    vi.stubEnv('POUTINE_GATE_FULL', '')
    const pieces = quickGatePieces('/tmp/poutine-gate-quick', ['electron/logger.ts', 'docs/technical-guide.md'])
    vi.unstubAllEnvs()
    expect(pieces.map((piece) => piece.id)).toEqual(['tsc', 'sast', 'secrets', 'lint', 'vitest'])
    const vitest = pieces.find((piece) => piece.id === 'vitest')
    const joined = vitest.args.join(' ')
    expect(joined).toContain('related --run --passWithNoTests')
    expect(joined).toContain('electron/logger.ts')
    expect(joined).not.toContain('src/tests/principleRatchets.test.ts')
    expect(joined).toContain(`--maxWorkers=${vitestWorkers(availableParallelism(), loadavg()[0], 'quick', totalmem())}`)
  })

  it('keeps a ratchet config change quick and runs the tests that read it', () => {
    const files = ['config/principle-ratchets.json', 'docs/technical-guide.md']
    expect(quickDecision(files)).toEqual({ mode: 'quick', reason: '' })
    const joined = quickGatePieces('/tmp/poutine-gate-quick', files, 0).find((piece) => piece.id === 'vitest').args.join(' ')
    expect(joined).toContain('src/tests/principleRatchets.test.ts')
    expect(joined).toContain('scripts/check-principles.test.mjs')
    expect(quickExtraTests(['config/no-compat-allowlist.json'], 0)).toContain('src/tests/noCompat.test.ts')
    expect(quickExtraTests(['config/concern-owner-allowlist.json'], 0)).toContain('src/tests/concernOwners.test.ts')
  })

  it('keeps a gate.mjs change quick and adds its own tests', () => {
    expect(quickDecision(['scripts/gate.mjs'])).toEqual({ mode: 'quick', reason: '' })
    expect(quickExtraTests(['scripts/gate.mjs'], 1)).toContain('scripts/gate.test.mjs')
  })

  it('falls back to the test files named for a source when no test imports it (the fail-fast stage ran the guards)', () => {
    const listDir = (dir) => (dir === 'src/domain'
      ? ['note.ts', 'note.test.ts', 'note.extra.spec.tsx', 'notebook.test.ts', 'other.spec.tsx', 'README.md']
      : ['after-pack-notices.test.mjs', 'generate-remote-image-policy.test.mjs'])
    const extra = quickExtraTests(['src/domain/note.ts'], 0, listDir)
    expect(extra).toEqual(['src/domain/note.test.ts', 'src/domain/note.extra.spec.tsx'])
    expect(quickExtraTests(['src/domain/note.ts'], 3, listDir)).toEqual([])
    expect(quickExtraTests(['docs/technical-guide.md'], 0, listDir)).toEqual([])
    expect(quickExtraTests(['scripts/generate-remote-image-policy.mjs'], 0, listDir)).toEqual(['scripts/generate-remote-image-policy.test.mjs'])
  })

  it('writes what ran, not what was asked for, as the mode line', () => {
    expect(quickModeLine({ mode: 'quick', reason: '' }, 7)).toBe('quick, 7 related test files')
    expect(quickModeLine({ mode: 'full', reason: 'package.json can affect every test' }, null)).toBe('full: package.json can affect every test')
  })

  it('gives the vitest pieces Node\'s compile cache in the gate cache', () => {
    expect(vitestPieceEnv('/cache/gate')).toEqual({ NODE_COMPILE_CACHE: '/cache/gate/node-compile-cache' })
    const slowTests = slowTestsRequested({ flag: true })
    for (const pieces of [commitGatePieces('/tmp/poutine-gate-cc', relatedPlan(['src/domain/note.ts'], { slowTests })), quickGatePieces('/tmp/poutine-gate-cc', ['src/domain/note.ts'], 1, { slow: true })]) {
      for (const id of ['vitest', 'vitest:bench']) expect(pieces.find((piece) => piece.id === id).env, id).toEqual(vitestPieceEnv())
      expect(pieces.find((piece) => piece.id === 'tsc').env).toBeUndefined()
    }
  })

  it('starts a small related vitest run at once and queues the whole suite or a large related run for a heavy slot', () => {
    const vitest = (plan) => commitGatePieces('/tmp/poutine-gate-queue', plan).find((piece) => piece.id === 'vitest')
    const small = vitest(relatedPlan(['src/domain/note.ts'], { relatedCount: unqueuedRelatedFileCap - 1, pathTests: ['x.test.ts'] }))
    expect(small.command).toBe(process.execPath)
    expect(small.args[0]).toBe('node_modules/vitest/vitest.mjs')
    const large = vitest(relatedPlan(['src/domain/note.ts'], { relatedCount: unqueuedRelatedFileCap, pathTests: ['x.test.ts'] }))
    expect(isHeavy(large)).toBe(true)
    expect(heavyArgs(large).slice(0, 2)).toEqual([process.execPath, 'node_modules/vitest/vitest.mjs'])
    expect(isHeavy(vitest(null))).toBe(true)
  })

  it('computes vitest workers from the free CPU (cores less the load average), the mode, a floor and a cap', () => {
    expect(vitestWorkers(18, 0, 'full')).toBe(vitestWorkerCap)
    expect(vitestWorkerCap).toBe(14)
    expect(vitestWorkers(18, 0, 'quick')).toBe(14)
    expect(vitestWorkers(18, 8, 'full')).toBe(6)
    expect(vitestWorkers(18, 8.9, 'quick')).toBe(6)
    // Busy heavy slots no longer divide the pool: only the load does.
    expect(vitestWorkers(18, 16, 'full')).toBe(vitestWorkerFloor)
    expect(vitestWorkers(18, 18, 'quick')).toBe(vitestWorkerFloor)
    expect(vitestWorkerFloor).toBe(4)
    expect(vitestWorkers(4, 0, 'full')).toBe(4)
    // Above the core count every run, slotless or not, drops to 2 workers.
    expect(vitestWorkerOverloadFloor).toBe(2)
    expect(vitestWorkers(18, 18.5, 'full')).toBe(2)
    expect(vitestWorkers(18, 48, 'quick')).toBe(2)
    expect(vitestWorkers(18, 0, 'full', concurrentGateBytes - 1)).toBe(2)
    expect(vitestWorkers(18, 0, 'full', concurrentGateBytes)).toBe(vitestWorkerCap)
  })

  it('accepts --staged and still rejects an empty --only before building a worktree', () => {
    const result = spawnSync(process.execPath, ['scripts/gate.mjs', '--staged', '--only'], { encoding: 'utf8' })
    expect(result.status).toBe(64)
    expect(result.stderr).toContain('nothing ran')
    expect(result.stderr).not.toContain('unknown argument')
  })

  it('clones node_modules (cp -c on macOS, cp --reflink=auto on Linux) and deleting the clone leaves the source', () => {
    const source = temp.make('poutine-gate-clone-src-')
    const parent = temp.make('poutine-gate-clone-dst-')
    try {
      writeFileSync(join(source, 'a.txt'), 'kept\n')
      const dest = join(parent, 'modules')
      expect(nodeModulesCloneArgs(source, dest, 'darwin')).toEqual(['-cR', source, dest])
      expect(nodeModulesCloneArgs(source, dest, 'linux')).toEqual(['-R', '--reflink=auto', source, dest])
      const args = nodeModulesCloneArgs(source, dest)
      expect(args.includes('-f') || args.includes('--force')).toBe(false)
      const launched = launchPortableTool('cp', args)
      expect(spawnSync(launched.command, launched.args, { encoding: 'utf8' }).status).toBe(0)
      expect(readFileSync(join(dest, 'a.txt'), 'utf8')).toBe('kept\n')
      rmSync(parent, { recursive: true, force: true })
      expect(readFileSync(join(source, 'a.txt'), 'utf8')).toBe('kept\n')
    } finally {
      rmSync(source, { recursive: true, force: true })
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('checks out the index in a temp worktree and does not stash or change the working tree', async () => {
    const repo = temp.make('poutine-gate-staged-repo-')
    const git = (cwd, args) => spawnSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' })
    try {
      expect(git(repo, ['init', '-q']).status).toBe(0)
      writeFileSync(join(repo, 'note.txt'), 'base\n')
      expect(git(repo, ['add', 'note.txt']).status).toBe(0)
      expect(git(repo, ['commit', '-q', '-m', 'init']).status).toBe(0)
      writeFileSync(join(repo, 'note.txt'), 'staged\n')
      expect(git(repo, ['add', 'note.txt']).status).toBe(0)
      writeFileSync(join(repo, 'note.txt'), 'working\n')
      writeFileSync(join(repo, 'junk.txt'), 'untracked\n')
      const index = git(repo, ['rev-parse', ':note.txt']).stdout.trim()
      const work = git(repo, ['hash-object', 'note.txt']).stdout.trim()
      expect(work).not.toBe(index)
      let snapshot = ''
      let junkStatus = 0
      await withStagedSnapshot(async (dir) => {
        snapshot = git(dir, ['rev-parse', 'HEAD:note.txt']).stdout.trim()
        junkStatus = git(dir, ['cat-file', '-e', 'HEAD:junk.txt']).status
        return 0
      }, repo)
      expect(snapshot).toBe(index)
      expect(junkStatus).not.toBe(0)
      expect(git(repo, ['hash-object', 'note.txt']).stdout.trim()).toBe(work)
      expect(git(repo, ['stash', 'list']).stdout).toBe('')
      expect(git(repo, ['status', '--porcelain']).stdout).toContain('note.txt')
      expect(git(repo, ['worktree', 'list', '--porcelain']).stdout).not.toContain('/snapshot')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('ignores a node_modules symlink, as a prepared worktree has, so the commit hook\'s snapshot export is clean', () => {
    const repo = temp.make('poutine-gate-nm-symlink-')
    const git = (args) => spawnSync(gitBin, ['-C', repo, ...args], { encoding: 'utf8' })
    expect(git(['init', '-q']).status).toBe(0)
    writeFileSync(join(repo, '.gitignore'), readFileSync(join(repoRoot, '.gitignore')))
    symlinkSync(repoRoot, join(repo, 'node_modules'))
    expect(git(['status', '--porcelain', '--untracked-files=normal']).stdout).not.toContain('node_modules')
    mkdirSync(join(repo, 'sub', 'node_modules'), { recursive: true })
    writeFileSync(join(repo, 'sub', 'node_modules', 'x.js'), '')
    expect(git(['status', '--porcelain', '--untracked-files=normal']).stdout).not.toContain('node_modules')
  })

  it('fails a full gate on an untracked file and an unstaged edit, and a quick gate only warns', async () => {
    const repo = temp.make('poutine-gate-hygiene-')
    const git = (args) => spawnSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' })
    try {
      expect(git(['init', '-q']).status).toBe(0)
      writeFileSync(join(repo, 'note.txt'), 'base\n')
      writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n')
      expect(git(['add', 'note.txt', '.gitignore']).status).toBe(0)
      expect(git(['commit', '-q', '-m', 'init']).status).toBe(0)
      const clean = await workingTreeHygiene(repo, 'full')
      expect(clean.ok).toBe(true)
      expect(clean.text).toBe('')
      writeFileSync(join(repo, 'note.txt'), 'edited\n')
      writeFileSync(join(repo, 'junk.txt'), 'scratch\n')
      writeFileSync(join(repo, 'ignored.txt'), 'skip\n')
      const full = await workingTreeHygiene(repo, 'full')
      expect(full.ok).toBe(false)
      expect(full.text).toContain('?? junk.txt')
      expect(full.text).toContain('note.txt')
      expect(full.text).not.toContain('ignored.txt')
      const quick = await workingTreeHygiene(repo, 'quick')
      expect(quick.ok).toBe(true)
      expect(quick.text).toContain('warning')
      expect(quick.text).toContain('?? junk.txt')
      expect(quick.text).toContain('note.txt')
      expect(hygieneReport('M  staged.txt\n?? extra.txt\n').unstaged).toEqual([])
      expect(hygieneReport('M  staged.txt\n?? extra.txt\n').untracked).toEqual(['?? extra.txt'])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('keeps tsc incremental build info in the gate cache', () => {
    const code = [
      "const ts = require('typescript')",
      'const read = ts.readConfigFile(process.env.TSCONFIG, ts.sys.readFile)',
      'if (read.error) process.exit(2)',
      'const options = read.config.compilerOptions',
      "process.stdout.write(String(options.incremental) + '\\n' + options.tsBuildInfoFile)",
    ].join('; ')
    for (const [file, info] of [
      ['tsconfig.app.json', './node_modules/.cache/poutine-gate/tsconfig.app.tsbuildinfo'],
      ['tsconfig.node.json', './node_modules/.cache/poutine-gate/tsconfig.node.tsbuildinfo'],
    ]) {
      const result = spawnSync(process.execPath, ['--input-type=commonjs', '-e', code], { encoding: 'utf8', env: { ...process.env, TSCONFIG: file } })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toBe(`true\n${info}`)
    }
  })

  it('points a staged worktree at the main gate cache and leaves that cache after cleanup', async () => {
    expect(() => gateCacheDir('/tmp/repo', 'relative')).toThrow(/absolute/u)
    expect(gateCacheDir('/tmp/repo', '/tmp/cache')).toBe('/tmp/cache')
    const repo = temp.make('poutine-gate-cache-repo-')
    const previous = process.env.POUTINE_GATE_CACHE
    delete process.env.POUTINE_GATE_CACHE
    const git = (args) => spawnSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' })
    try {
      expect(git(['init', '-q']).status).toBe(0)
      writeFileSync(join(repo, 'a.txt'), 'one\n')
      expect(git(['add', 'a.txt']).status).toBe(0)
      expect(git(['commit', '-q', '-m', 'first']).status).toBe(0)
      writeFileSync(join(repo, 'a.txt'), 'two\n')
      expect(git(['add', 'a.txt']).status).toBe(0)
      const cache = join(repo, 'node_modules', '.cache', 'poutine-gate')
      expect(spawnSync(mkdirBin, ['-p', cache]).status).toBe(0)
      writeFileSync(join(cache, 'marker.txt'), 'keep\n')
      await withStagedSnapshot(async (dir) => {
        const link = join(dir, 'node_modules', '.cache', 'poutine-gate')
        expect(spawnSync(testBin, ['-L', link]).status).toBe(0)
        // The child gate sees the staged change set, as on the hook's snapshot.
        expect(await snapshotChangedFiles(dir)).toEqual(['a.txt'])
        writeFileSync(join(link, 'from-snapshot.txt'), 'seen\n')
        // Through the link the atomic writer records nothing; the child gate gets the real cache.
        expect(recordPass(join(gateCacheDir(dir, ''), 'passes'), 'vitest', 'staged-key')).toBe(false)
        const childCache = gateCacheDir(dir, stagedChildEnv(repo).POUTINE_GATE_CACHE)
        expect(recordPass(join(childCache, 'passes'), 'vitest', 'staged-key')).toBe(true)
        expect(failureStore(join(childCache, 'failures')).record('vitest', ['a.test.ts'])).toBe(true)
        return 0
      }, repo)
      expect(spawnSync(testBin, ['-s', join(cache, 'marker.txt')]).status).toBe(0)
      expect(spawnSync(testBin, ['-s', join(cache, 'from-snapshot.txt')]).status).toBe(0)
      expect(findPass(join(cache, 'passes'), 'vitest', 'staged-key')).not.toBeNull()
      expect(failureStore(join(cache, 'failures')).read('vitest')).toEqual(['a.test.ts'])
    } finally {
      if (previous === undefined) delete process.env.POUTINE_GATE_CACHE
      else process.env.POUTINE_GATE_CACHE = previous
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
