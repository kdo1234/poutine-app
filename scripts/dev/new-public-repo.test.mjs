import { spawnSync } from 'node:child_process'
import { bashBin, unixToolEnv } from '../lib/systemBins.mjs'
import { gitBin } from '../lib/gitBin.mjs'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { useTempDirs } from '../../src/test/tempDirs'

const script = resolve(import.meta.dirname, 'new-public-repo.sh')
const temp = useTempDirs('new-public-repo-')
const email = '12345+pat-example@users.noreply.github.com'
const author = `- <${email}>`
const repoRoot = resolve(import.meta.dirname, '../..')

/** The caller's env without the GIT_* a commit hook sets, which would aim git at the real repo. */
function cleanEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return unixToolEnv({ ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra })
}
const git = (cwd, ...args) => spawnSync(gitBin, ['-c', 'user.name=Old Author', '-c', 'user.email=old@example.com', ...args], { cwd, encoding: 'utf8', env: cleanEnv() })

function fakeGitleaks(dir, body) {
  const path = join(dir, 'fake-gitleaks')
  writeFileSync(path, `#!/bin/bash\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}
const cleanGitleaks = 'exit 0'
// Writes the report as gitleaks does (--report-path <file>), with --redact's masked value, and fails.
const leakyGitleaks = `while [ $# -gt 0 ]; do [ "$1" = --report-path ] && r=$2; shift; done
printf '[{"File":"src/leak.ts","StartLine":7,"RuleID":"aws-access-token","Secret":"REDACTED"}]' > "$r"; exit 1`

describe('new-public-repo.sh', () => {
  let root, source, fake
  const run = (args, env = {}) => spawnSync(bashBin, [script, ...args], { cwd: source, encoding: 'utf8', env: cleanEnv({ POUTINE_GITLEAKS_BIN: fake, ...env }) })
  const good = (target) => [target, '--commit', 'HEAD', '--message', 'First public commit', '--email', email]
  const state = () => [git(source, 'rev-parse', 'HEAD').stdout, git(source, 'remote', '-v').stdout, git(source, 'status', '--porcelain').stdout, git(source, 'rev-list', '--all', '--count').stdout]

  beforeEach(() => {
    root = temp.make()
    source = join(root, 'source')
    mkdirSync(join(source, 'tasks/S1'), { recursive: true })
    mkdirSync(join(source, 'docs/audits'), { recursive: true })
    mkdirSync(join(source, 'scripts/dev'), { recursive: true })
    mkdirSync(join(source, 'scripts/lib'), { recursive: true })
    mkdirSync(join(source, 'config'), { recursive: true })
    mkdirSync(join(source, 'ios/App'), { recursive: true })
    for (const file of ['scripts/dev/public-export-prune.mjs', 'scripts/check-public-export.mjs', 'scripts/lib/splitLines.mjs', 'scripts/lib/gitBin.mjs', 'scripts/lib/windowsEnv.mjs', 'scripts/lib/textTails.mjs', 'scripts/lib/signingTeam.mjs', 'electron/platform/host.ts']) {
      mkdirSync(join(source, file, '..'), { recursive: true })
      copyFileSync(join(repoRoot, file), join(source, file))
    }
    writeFileSync(join(source, 'config/public-export.json'), JSON.stringify({ excludes: ['tasks', 'docs/audits'], pending: [] }))
    writeFileSync(join(source, 'ios/App/project.pbxproj'), 'a = 1;\nb = 2;\n')
    writeFileSync(join(source, 'kept.txt'), 'first\n')
    writeFileSync(join(source, 'tasks/S1/report.md'), 'internal\n')
    writeFileSync(join(source, 'docs/audits/sweep.md'), 'internal\n')
    git(source, 'init', '-q', '-b', 'main')
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', 'old commit one')
    writeFileSync(join(source, 'kept.txt'), 'second\n')
    git(source, 'commit', '-q', '-a', '-m', 'old commit two')
    git(source, 'remote', 'add', 'origin', 'https://example.invalid/old.git')
    fake = fakeGitleaks(root, cleanGitleaks)
  })

  it('builds one commit with only the tree, no remote and no hooks, and leaves this repo alone', () => {
    const before = state()
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(0)
    expect(git(target, 'rev-list', '--all', '--count').stdout.trim()).toBe('1')
    expect(git(target, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%B').stdout.trim()).toBe(`${author}|${author}|First public commit`)
    expect(git(target, 'remote').stdout).toBe('')
    expect(readFileSync(join(target, 'kept.txt'), 'utf8')).toBe('second\n')
    expect(existsSync(join(target, 'tasks'))).toBe(false)
    expect(existsSync(join(target, 'docs/audits'))).toBe(false)
    expect(existsSync(join(target, '.git/hooks'))).toBe(false)
    expect(git(target, 'log', '--all', '--format=%s').stdout).not.toContain('old commit')
    expect(git(target, 'config', '--local', 'user.name').stdout.trim()).toBe('-')
    expect(git(target, 'config', '--local', 'user.email').stdout.trim()).toBe(email)
    expect(readFileSync(join(target, 'ios/App/project.pbxproj'), 'utf8')).toBe('a = 1;\nb = 2;\n')
    expect(res.stdout).toMatch(/tasks \(1 files\)/u)
    expect(res.stdout).toMatch(/docs\/audits \(1 files\)/u)
    expect(res.stdout).toMatch(/python3 scripts\/dev\/install_commit_hook\.py/u)
    expect(res.stdout).toMatch(/git remote add origin/u)
    expect(state()).toEqual(before)
  })

  it('never takes the author from git config, and --name replaces the dash', () => {
    const env = { GIT_AUTHOR_NAME: 'Env Name', GIT_AUTHOR_EMAIL: 'env@example.com', GIT_COMMITTER_NAME: 'Env Name', GIT_COMMITTER_EMAIL: 'env@example.com' }
    const target = join(root, 'public')
    expect(run([...good(target), '--name', 'Pat Example'], env).status).toBe(0)
    expect(git(target, 'log', '-1', '--format=%an <%ae>|%cn <%ce>').stdout.trim()).toBe(`Pat Example <${email}>|Pat Example <${email}>`)
  })

  it('stops, leaving no target, when the export still names the owner initial', () => {
    writeFileSync(join(source, 'kept.txt'), `a rule (${'K'} 2026-10-31)\n`)
    git(source, 'commit', '-q', '-a', '-m', 'initial')
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(1)
    expect(res.stderr).toMatch(/kept\.txt:1: the owner's initial/u)
    expect(existsSync(target)).toBe(false)
  })

  it("stops, leaving no target, when the export names the source checkout's own Apple team id", () => {
    const team = ['ABCDE', '12345'].join('')
    writeFileSync(join(source, 'ios/App/Signing.local.xcconfig'), `DEVELOPMENT_TEAM = ${team}\n`)
    writeFileSync(join(source, '.gitignore'), 'ios/App/Signing.local.xcconfig\n')
    writeFileSync(join(source, 'kept.txt'), `team ${team}\n`)
    git(source, 'add', '.gitignore')
    git(source, 'commit', '-q', '-a', '-m', 'team')
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(1)
    expect(res.stderr).toMatch(/kept\.txt:1: this checkout's Apple team id/u)
    expect(res.stderr).not.toContain(team)
    expect(existsSync(target)).toBe(false)
  })

  it('stops, leaving no target, when the export still names a home path', () => {
    writeFileSync(join(source, 'kept.txt'), `see ${['/Users', 'k'].join('/')}/Documents\n`)
    git(source, 'commit', '-q', '-a', '-m', 'path')
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(1)
    expect(res.stderr).toMatch(/kept\.txt:1: the owner's home path/u)
    expect(existsSync(target)).toBe(false)
  })

  it('exports the named commit, not the working tree', () => {
    writeFileSync(join(source, 'kept.txt'), 'uncommitted\n')
    const target = join(root, 'public')
    expect(run([target, '--commit', 'HEAD~1', '--message', 'm', '--email', email]).status).toBe(0)
    expect(readFileSync(join(target, 'kept.txt'), 'utf8')).toBe('first\n')
  })

  it('warns about personal text it finds', () => {
    const home = join(root, 'home')
    writeFileSync(join(source, 'kept.txt'), `see ${home}${sep}Documents and Quillon\n`)
    git(source, 'commit', '-q', '-a', '-m', 'personal')
    const res = run(good(join(root, 'public')), { HOME: home, USERPROFILE: home })
    expect(res.status).toBe(0)
    expect(res.stdout).toMatch(/WARNING: personal text[\s\S]*kept\.txt:1/u)
    expect(run(good(join(root, 'second')), { HOME: join(root, 'other'), POUTINE_PERSONAL_TEXT: 'Quillon' }).stdout).toMatch(/kept\.txt:1/u)
  })

  it.each([
    ['no target', () => [], /no target/u],
    ['two targets', (t) => [t, `${t}2`, '--commit', 'HEAD', '--message', 'm', '--email', email], /more than one target/u],
    ['no commit named', (t) => [t, '--message', 'm', '--email', email], /--commit/u],
    ['a commit that does not exist', (t) => [t, '--commit', 'nope', '--message', 'm', '--email', email], /not a commit/u],
    ['no message', (t) => [t, '--commit', 'HEAD', '--email', email], /--message is empty/u],
    ['a blank message', (t) => [t, '--commit', 'HEAD', '--message', '  ', '--email', email], /--message is empty/u],
    ['no email', (t) => [t, '--commit', 'HEAD', '--message', 'm'], /--email is required/u],
    ['an email that is not a GitHub no-reply address', (t) => [t, '--commit', 'HEAD', '--message', 'm', '--email', 'pat@example.com'], /--email must be a GitHub no-reply/u],
    ['the old --author option', (t) => [t, '--commit', 'HEAD', '--message', 'm', '--author', 'Pat <pat@example.com>'], /unknown option --author/u],
    ['a name with angle brackets', (t) => [t, '--commit', 'HEAD', '--message', 'm', '--email', email, '--name', 'a<b'], /--name must not/u],
    ['an option it does not know', (t) => [t, ...['--commit', 'HEAD', '--message', 'm', '--email', email], '--remote', 'x'], /unknown option --remote/u],
    ['a flag with no value', (t) => [t, '--commit'], /--commit needs a value/u],
  ])('refuses %s and creates nothing', (_, args, reason) => {
    const target = join(root, 'public')
    const res = run(args(target))
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(reason)
    expect(existsSync(target)).toBe(false)
  })

  it('refuses a target that exists, even an empty one, and leaves it as it was', () => {
    const target = join(root, 'public')
    mkdirSync(target)
    writeFileSync(join(target, 'mine.txt'), 'mine\n')
    const res = run(good(target))
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/already exists/u)
    expect(readFileSync(join(target, 'mine.txt'), 'utf8')).toBe('mine\n')
  })

  it('refuses a target inside this repo', () => {
    const before = state()
    const res = run(good(join(source, 'public')))
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/inside this repo/u)
    expect(state()).toEqual(before)
  })

  it('refuses a target whose parent is missing', () => {
    const res = run(good(join(root, 'no/such/public')))
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/parent/u)
  })

  it('refuses to run outside a git repo', () => {
    const res = spawnSync(bashBin, [script, ...good(join(root, 'public'))], { cwd: root, encoding: 'utf8', env: cleanEnv({ POUTINE_GITLEAKS_BIN: fake, GIT_CEILING_DIRECTORIES: root }) })
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/inside the source repo/u)
  })

  it('refuses when gitleaks is missing, since nothing could check the export', () => {
    const target = join(root, 'public')
    const res = run(good(target), { POUTINE_GITLEAKS_BIN: join(root, 'no-gitleaks') })
    expect(res.status).toBe(2)
    expect(res.stderr).toMatch(/gitleaks is not installed/u)
    expect(existsSync(target)).toBe(false)
  })

  it('stops on a gitleaks finding: no commit, no target left, and the finding names file, line and rule only', () => {
    fake = fakeGitleaks(root, leakyGitleaks)
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(1)
    expect(res.stderr).toMatch(/src\/leak\.ts:7 aws-access-token/u)
    expect(res.stderr).toMatch(/STOPPED/u)
    expect(res.stderr).not.toMatch(/REDACTED/u)
    expect(existsSync(target)).toBe(false)
  })

  // The repo's own allowlist hides the literal from the first scan; only the default-rules scan sees it.
  const realGitleaks = spawnSync('gitleaks', ['version'], { encoding: 'utf8' }).status === 0
  it.skipIf(!realGitleaks)('stops on a provider key shape the repo allowlist hides, with the default rules', () => {
    const planted = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('')
    writeFileSync(join(source, 'planted.txt'), `key = ${planted}\n`)
    writeFileSync(join(source, '.gitleaks.toml'), `[extend]\nuseDefault = true\n[[allowlists]]\nregexes = ['''^${planted}$''']\n`)
    git(source, 'add', '-A')
    git(source, 'commit', '-q', '-m', 'plant')
    const target = join(root, 'public')
    const res = run(good(target), { POUTINE_GITLEAKS_BIN: 'gitleaks' })
    expect(res.status).toBe(1)
    expect(res.stderr).toMatch(/planted\.txt:1 aws-access-token/u)
    expect(res.stderr).toMatch(/default rules/u)
    expect(existsSync(target)).toBe(false)
  })

  it('stops when gitleaks cannot run: a crash is not a clean scan', () => {
    fake = fakeGitleaks(root, 'exit 126')
    const target = join(root, 'public')
    const res = run(good(target))
    expect(res.status).toBe(1)
    expect(existsSync(target)).toBe(false)
  })
})
