import { spawnSync } from 'node:child_process'
import { gitBin } from '../lib/gitBin.mjs'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planTrailerProblems } from '../gate.mjs'
import { planTrailerFix, strayPlanItemLines } from './plan-trailers.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'
import { pinnedNodePath } from '../lib/nodePin.mjs'

const temp = useTempDirs('poutine-', { until: 'all' })

const good = 'fix: a thing\n\nBody.\n\nPlan-Item: S9\nPlan-Item-Done: S9\nCo-Authored-By: A <a@b>\n'
const split = 'fix: a thing\n\nBody.\n\nPlan-Item: S9\nPlan-Item-Done: S9\n\nCo-Authored-By: A <a@b>\n'

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', HOME: tmpdir() }
const git = (repo, ...args) => spawnSync(gitBin, ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
function repo() {
  const dir = temp.make('plan-trailers-test-')
  dirs.push(dir)
  git(dir, 'init', '-q', '-b', 'fix/review-findings')
  git(dir, 'commit', '-q', '--allow-empty', '-m', split)   // on the base: never checked again
  git(dir, 'switch', '-q', '-c', 'side/x')
  return dir
}

describe('Plan-Item lines are git trailers', () => {
  it('names the Plan-Item lines git does not parse as trailers', () => {
    const parsed = (message) => spawnSync(gitBin, ['interpret-trailers', '--parse'], { input: message, encoding: 'utf8' }).stdout
    expect(strayPlanItemLines(good, parsed(good))).toEqual([])
    expect(strayPlanItemLines(split, parsed(split))).toEqual(['Plan-Item: S9', 'Plan-Item-Done: S9'])
    expect(strayPlanItemLines('fix: Plan-Item: in the subject\n', '')).toEqual([])
  })

  it('the gate refuses a split message for this commit and a branch commit, and passes good ones', async () => {
    const dir = repo()
    const msg = join(dir, 'msg.txt')
    writeFileSync(msg, good)
    git(dir, 'commit', '-q', '--allow-empty', '-m', good)
    expect(await planTrailerProblems(dir, { POUTINE_COMMIT_MSG: msg })).toEqual([])
    writeFileSync(msg, split)
    expect(await planTrailerProblems(dir, { POUTINE_COMMIT_MSG: msg })).toEqual([`this commit: Plan-Item: S9, Plan-Item-Done: S9 is not a git trailer; ${planTrailerFix}`])
    git(dir, 'commit', '-q', '--allow-empty', '-m', split.replace('a thing', 'another'))
    const hash = git(dir, 'rev-parse', '--short', 'HEAD').stdout.trim()
    expect(await planTrailerProblems(dir, {})).toEqual([`commit ${hash}: Plan-Item: S9, Plan-Item-Done: S9 is not a git trailer; ${planTrailerFix}`])
  })

  it("finds the hook's message from its snapshot worktree's name", async () => {
    const dir = repo()
    const slot = join(dirs[0], 'slot-a')
    git(dir, 'worktree', 'add', '-q', '-b', 'side/a', slot)
    const top = git(slot, 'rev-parse', '--show-toplevel').stdout.trim()
    const key = createHash('md5').update(top).digest('hex').slice(0, 8)
    const snap = join(dirs[0], 'gate-wt', `slot-a-${key}`)
    git(dir, 'worktree', 'add', '-q', '--detach', snap)
    const gitDir = git(slot, 'rev-parse', '--absolute-git-dir').stdout.trim()
    writeFileSync(join(gitDir, 'COMMIT_EDITMSG'), split)
    expect(await planTrailerProblems(snap, {})).toEqual([`this commit: Plan-Item: S9, Plan-Item-Done: S9 is not a git trailer; ${planTrailerFix}`])
    writeFileSync(join(gitDir, 'COMMIT_EDITMSG'), good)
    expect(await planTrailerProblems(snap, {})).toEqual([])
  })

  it('a gate in the working tree checks the commit being made, and not the message of a commit already made', async () => {
    const dir = repo()
    const gitDir = git(dir, 'rev-parse', '--absolute-git-dir').stdout.trim()
    const msgFile = join(gitDir, 'COMMIT_EDITMSG')
    const headTime = Number(git(dir, 'log', '-1', '--format=%ct').stdout.trim())
    const problem = [`this commit: Plan-Item: S9, Plan-Item-Done: S9 is not a git trailer; ${planTrailerFix}`]
    writeFileSync(msgFile, split)
    utimesSync(msgFile, headTime - 10, headTime - 10)
    expect(await planTrailerProblems(dir, {})).toEqual([])   // left behind by an earlier commit
    utimesSync(msgFile, headTime + 10, headTime + 10)
    expect(await planTrailerProblems(dir, {})).toEqual(problem)   // written after HEAD: the commit being made
    writeFileSync(msgFile, good)
    utimesSync(msgFile, headTime + 10, headTime + 10)
    expect(await planTrailerProblems(dir, {})).toEqual([])
  })

  it('a commit made in the same second as HEAD is the commit being made; HEAD\'s own message is not', async () => {
    const dir = repo()
    const gitDir = git(dir, 'rev-parse', '--absolute-git-dir').stdout.trim()
    const msgFile = join(gitDir, 'COMMIT_EDITMSG')
    const headTime = Number(git(dir, 'log', '-1', '--format=%ct').stdout.trim())
    git(dir, 'commit', '-q', '--allow-empty', '-m', split)
    const sameSecond = Number(git(dir, 'log', '-1', '--format=%ct').stdout.trim())
    writeFileSync(msgFile, split.replace('a thing', 'the next thing'))
    utimesSync(msgFile, sameSecond, sameSecond)
    expect(await planTrailerProblems(dir, {})).toContainEqual(`this commit: Plan-Item: S9, Plan-Item-Done: S9 is not a git trailer; ${planTrailerFix}`)
    writeFileSync(msgFile, split)   // the message HEAD was made with, left behind in the same second
    utimesSync(msgFile, sameSecond, sameSecond)
    expect((await planTrailerProblems(dir, {})).filter((line) => line.startsWith('this commit'))).toEqual([])
    expect(headTime).toBeLessThanOrEqual(sameSecond)
  })

  it('a quick gate refuses a bad trailer at once, while every gate slot is held', () => {
    const tmp = temp.make('plan-trailers-slots-')
    dirs.push(tmp)
    mkdirSync(join(tmp, 'poutine-gate-slots'))
    writeFileSync(join(tmp, 'poutine-gate-slots', 'slot-1.lock'), `${process.pid}\n`)   // this process holds the only slot
    const msg = join(tmp, 'msg.txt')
    writeFileSync(msg, split)
    // The gate refuses any node but the pinned one first, so the child is the pinned node whatever shell runs this test.
    const childEnv = { ...process.env, TMPDIR: tmp, POUTINE_GATE_SLOTS: '1', POUTINE_COMMIT_MSG: msg }
    delete childEnv.POUTINE_GATE_SLOT_HELD
    const result = spawnSync(pinnedNodePath(), ['scripts/gate.mjs', '--quick', 'scripts/dev/plan-trailers.mjs'], { encoding: 'utf8', env: childEnv, timeout: 20_000 })
    expect(result.status).toBe(1)
    // the fail-fast stage's trailer check runs first, and a failure there starts none of its other checks
    expect(result.stdout).toContain('is not a git trailer')
    // css-parse is listed first when the staged change touches a CSS file
    expect(result.stdout).toMatch(/did not start; not run or stopped: (css-parse, )?generated,/)
    expect(`${result.stdout}${result.stderr}`).not.toContain('waiting for a gate slot')
  }, 30_000)

  it('a commit that changes a merge proof snapshot needs a Snapshot-Change trailer, and one with it is fine', async () => {
    const snapshot = 'shared/contracts/merge/policy-snapshot.json'
    const withoutTrailer = repo()
    mkdirSync(join(withoutTrailer, 'shared/contracts/merge'), { recursive: true })
    writeFileSync(join(withoutTrailer, snapshot), '{}\n')
    git(withoutTrailer, 'add', '-A')
    git(withoutTrailer, 'commit', '-q', '-m', 'fix: a snapshot\n\nPlan-Item: S9\n')
    const hash = git(withoutTrailer, 'rev-parse', '--short', 'HEAD').stdout.trim()
    expect(await planTrailerProblems(withoutTrailer, {})).toEqual([`commit ${hash}: ${snapshot} changed without a "Snapshot-Change: <why merge results change>" trailer`])
    const withTrailer = repo()
    mkdirSync(join(withTrailer, 'shared/contracts/merge'), { recursive: true })
    writeFileSync(join(withTrailer, snapshot), '{}\n')
    git(withTrailer, 'add', '-A')
    git(withTrailer, 'commit', '-q', '-m', 'fix: a snapshot\n\nPlan-Item: S9\nSnapshot-Change: card tags merge\n')
    expect(await planTrailerProblems(withTrailer, {})).toEqual([])
  })

  it('a Snapshot-Change line that is not in the last paragraph is no trailer, for a staged snapshot (the cfg-proof rule)', async () => {
    const snapshot = 'src/domain/__snapshots__/x/y.snap'
    const notTrailer = 'fix: a snapshot\n\nSnapshot-Change: card tags merge\n\nPlan-Item: S9\nCo-Authored-By: A <a@b>\n'
    const realTrailer = 'fix: a snapshot\n\nPlan-Item: S9\nSnapshot-Change: card tags merge\nCo-Authored-By: A <a@b>\n'
    const staged = repo()
    mkdirSync(join(staged, 'src/domain/__snapshots__/x'), { recursive: true })
    writeFileSync(join(staged, snapshot), 'a\n')
    git(staged, 'add', '-A')
    const msg = join(dirname(staged), `${basename(staged)}-msg.txt`)
    writeFileSync(msg, notTrailer)
    expect(await planTrailerProblems(staged, { POUTINE_COMMIT_MSG: msg })).toEqual([`this commit: ${snapshot} changed without a "Snapshot-Change: <why merge results change>" trailer`])
    writeFileSync(msg, realTrailer)
    expect(await planTrailerProblems(staged, { POUTINE_COMMIT_MSG: msg })).toEqual([])
    rmSync(msg)
  })
})
