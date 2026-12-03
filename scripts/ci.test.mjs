import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs.ts'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { missingCiTools } from './ci-provide.mjs'
import { hostPlatform } from '../electron/platform/host.ts'
import { ciSteps, parseCiArgs, runStep, selectCiSteps } from './ci.mjs'
import { depsRebuildPackages } from './deps-rebuild.mjs'

const tempDirs = useTempDirs('poutine-')

const repoRoot = join(__dirname, '..')

describe('local CI (npm run ci)', () => {
  // S14: the e2e projects drifted to 15 type errors while only CI checked them; tsc -b (the gate's tsc) now builds them too.
  it('typechecks every TypeScript project through the root references, the same tsc -b the commit gate runs', () => {
    const references = JSON.parse(readFileSync(join(repoRoot, 'tsconfig.json'), 'utf8')).references.map((reference) => reference.path)
    expect(references).toEqual(['./tsconfig.app.json', './tsconfig.node.json', './tsconfig.playwright.json', './tsconfig.electron-e2e.json'])
    expect(ciSteps.find((step) => step.id === 'typecheck').commands).toEqual([['npx', ['tsc', '-b']]])
  })

  it('runs typecheck, lint, repo checks, dependency advisories, the runtime provide, unit, Python, Swift, e2e and mobile layout in that order', () => {
    expect(ciSteps.map((step) => step.id)).toEqual(['typecheck', 'lint', 'repo-checks', 'security', 'sast', 'secrets', 'runtime', 'unit', 'python', 'swift', 'e2e', 'mobile-layout'])
    for (const step of ciSteps) expect(step.commands.length).toBeGreaterThan(0)
    expect(ciSteps.find((step) => step.id === 'runtime').commands).toEqual([['node', ['scripts/ci-provide.mjs']]])
  })

  it('selects steps with --only / --skip and rejects unknown ids', () => {
    expect(selectCiSteps(parseCiArgs(['--only', 'lint,unit'])).map((step) => step.id)).toEqual(['lint', 'unit'])
    expect(selectCiSteps(parseCiArgs(['--skip', 'swift,e2e'])).map((step) => step.id)).toEqual(['typecheck', 'lint', 'repo-checks', 'security', 'sast', 'secrets', 'runtime', 'unit', 'python', 'mobile-layout'])
    expect(parseCiArgs([])).toMatchObject({ failFast: false, list: false })
    expect(parseCiArgs(['--fail-fast', '--list'])).toMatchObject({ failFast: true, list: true })
    expect(() => parseCiArgs(['--only', 'nope'])).toThrow(/Unknown CI step "nope"/u)
    expect(selectCiSteps(parseCiArgs(['--only', 'typecheck', '--skip', 'typecheck']))).toEqual([])
    expect(selectCiSteps(parseCiArgs(['--only', ',']))).toEqual([])
  })

  it('exits 64 when the selected step list is empty', () => {
    const result = spawnSync(process.execPath, ['scripts/ci.mjs', '--only', 'typecheck', '--skip', 'typecheck'], { encoding: 'utf8' })
    expect(result.status).toBe(64)
    expect(result.stderr).toContain('nothing ran')
    expect(result.stdout).not.toContain('=== ci:')
  })

  it('installs python3 and git before the runtime step, which fails when either is missing', () => {
    const workflow = yaml.load(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'))
    const runs = Object.values(workflow.jobs)[0].steps.map((step) => step.run).filter(Boolean)
    const brew = runs.find((run) => run.startsWith('brew install'))
    expect(brew.split(' ').slice(2).sort()).toEqual(['git', 'gitleaks', 'osv-scanner', 'python', 'semgrep', 'swiftformat', 'swiftlint'])
    expect(missingCiTools({ python3: false, gitDaemon: true })).toEqual(['python3'])
    expect(missingCiTools({ python3: true, gitDaemon: false })).toEqual(['git daemon'])
    expect(missingCiTools({ python3: true, gitDaemon: true })).toEqual([])
  })

  it('is what the GitHub workflow runs, one job step per CI step, on macOS', () => {
    const workflow = yaml.load(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'))
    const jobs = Object.values(workflow.jobs)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]['runs-on']).toMatch(/^macos-/u)
    const runs = jobs[0].steps.map((step) => step.run).filter(Boolean)
    expect(runs).toContain('npm ci')
    const ciRuns = runs.filter((run) => run.startsWith('node scripts/ci.mjs'))
    expect(ciRuns).toEqual(ciSteps.map((step) => `node scripts/ci.mjs --only ${step.id} --fail-fast`))
    // generated:check regenerates the FSRS vectors with uv offline, so the runner fills uv's cache first.
    expect(runs.indexOf('uv sync --project python/fsrs-reference --frozen')).toBeGreaterThan(-1)
    expect(runs.indexOf('uv sync --project python/fsrs-reference --frozen')).toBeLessThan(runs.indexOf('node scripts/ci.mjs --only repo-checks --fail-fast'))
  })

  it('pins every action to a commit SHA and runs only the allowlisted install scripts after npm ci (SC7)', () => {
    const workflow = yaml.load(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'))
    const steps = Object.values(workflow.jobs)[0].steps
    const uses = steps.map((step) => step.uses).filter(Boolean)
    expect(uses.length).toBeGreaterThan(0)
    for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/u)
    const runs = steps.map((step) => step.run)
    expect(runs[runs.indexOf('npm ci') + 1]).toBe('npm run deps:rebuild')
    expect(readFileSync(join(repoRoot, '.npmrc'), 'utf8')).toMatch(/^ignore-scripts=true$/mu)
    const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
    // DL10: electron-builder's rebuild step would run native builds outside the allowlist.
    expect(packageJson.build.npmRebuild).toBe(false)
    expect(packageJson.scripts['deps:rebuild']).toBe('node scripts/deps-rebuild.mjs')
    const allowlist = JSON.parse(readFileSync(join(repoRoot, 'config', 'concern-owner-allowlist.json'), 'utf8')).checks['install-scripts-allowlist'].allowed
    const rebuilt = depsRebuildPackages('darwin')
    expect(rebuilt.length).toBeGreaterThan(0)
    for (const name of rebuilt) expect(allowlist).toContain(name)
    expect(readFileSync(join(repoRoot, 'scripts', 'deps-rebuild.mjs'), 'utf8')).toContain("'rebuild', '--ignore-scripts=false'")
  })

  it('runs the workflow with a read-only GITHUB_TOKEN', () => {
    const workflow = yaml.load(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'))
    expect(workflow.permissions).toEqual({ contents: 'read' })
  })

  it('cancels an in-progress run only for a pull request, so a push to main is not cancelled', () => {
    const workflow = yaml.load(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8'))
    expect(workflow.concurrency.group).toBe('ci-${{ github.ref }}')
    expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.event_name == 'pull_request' }}")
    expect(workflow.concurrency['cancel-in-progress']).not.toBe(true)
  })

  it('runs the app-shell render smoke before the rest of the unit suite', () => {
    const unit = ciSteps.find((step) => step.id === 'unit')
    const smoke = ['src', 'tests', 'app-shell.test.tsx'].join('/')
    expect(unit.commands[0]).toEqual(['npx', ['vitest', 'run', smoke, '-t', 'renders the shell$', '--bail', '1']])
    expect(unit.commands[1]).toEqual(['npx', ['vitest', 'run']])
  })

  it('takes down whatever a step left running when the step ends', async () => {
    // A step whose command starts a background process (like a dev server) and exits.
    // On Windows, `sh` is not on PATH and Git bash `$!` is not a Windows pid, so the
    // leftover is a detached Node process whose pid the step records.
    const dir = tempDirs.make('ci-step-')
    const pidFile = join(dir, 'pid')
    const commands = hostPlatform() === 'win32'
      ? [[process.execPath, ['-e', [
        'import { spawn } from "node:child_process"',
        'import { writeFileSync } from "node:fs"',
        'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true })',
        'writeFileSync(process.argv[1], String(child.pid))',
        'child.unref()',
      ].join('\n'), pidFile]]]
      : [['sh', ['-c', `sleep 30 & echo $! > ${pidFile}`]]]
    const step = { id: 'leaky', title: 'leaky', commands }
    const result = await runStep(step)
    expect(result.ok).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    const alive = (() => { try { process.kill(pid, 0); return true } catch { return false } })()
    if (alive) process.kill(pid, 'SIGKILL')
    expect(alive).toBe(false)
    expect(existsSync(pidFile)).toBe(true)
  })
})
