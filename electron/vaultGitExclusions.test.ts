import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import globCases from '../shared/contracts/filename-glob/cases.json' with { type: 'json' }
import vectors from '../shared/contracts/vault-git-exclusions/cases.json' with { type: 'json' }
import vaultGitExclusions from '../shared/vault-git-exclusions.json' with { type: 'json' }
import { filenameMatchesGlob, isVaultGitExcludedPath, parseVaultGitExclusions, vaultGitExclusionList, vaultGitignoreLine } from './vaultGitExclusions'
import { hardenedGitEnv } from './gitCommand'
import { committableRelativePath, isCommittableGitStatusPath, workspaceGitIgnoreContent } from './workspaceGit'
import { useTempDirs } from '../src/test/tempDirs'
import { gitBin } from '../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function gitIgnoreRepo(prefix: string) {
  const root = temp.make(prefix)
  roots.push(root)
  const env = hardenedGitEnv(process.env)
  // check-ignore rejects GIT_LITERAL_PATHSPECS ("pathspec magic not supported").
  // The inherited GIT_* leak is still scrubbed; only that one flag is dropped.
  delete env.GIT_LITERAL_PATHSPECS
  const git = (...args: string[]) => spawnSync(gitBin, args, { cwd: root, env, encoding: 'utf8' })
  expect(git('init', '-q').status).toBe(0)
  writeFileSync(join(root, '.gitignore'), workspaceGitIgnoreContent)
  return { root, git }
}

describe('vault git exclusions (RULE-1: shared/vault-git-exclusions.json)', () => {
  it('parses the three entry forms of the shared list', () => {
    expect(parseVaultGitExclusions(['cache', 'settings/app-settings.json', '**/.gitattributes', '*.local-backup'])).toEqual({
      directoryRoots: ['cache'],
      exactFiles: ['settings/app-settings.json'],
      anyDepthNames: ['.gitattributes'],
      filenameGlobs: ['*.local-backup'],
    })
    expect(() => parseVaultGitExclusions(['**/a/b'])).toThrow(/one name/u)
    expect(() => parseVaultGitExclusions(['a/*.txt'])).toThrow(/filename glob/u)
    expect(vaultGitignoreLine('cache')).toBe('/[Cc][Aa][Cc][Hh][Ee]/')
    expect(vaultGitignoreLine('logs')).toMatch(/^\//u)
    expect(vaultGitExclusionList.anyDepthNames).toEqual(['.gitattributes', '.DS_Store'])
    expect(vaultGitExclusions).toContain('**/.gitattributes')
  })

  for (const testCase of vectors.cases) {
    it(`shared vector: ${testCase.path} is ${testCase.excluded ? 'excluded' : 'synced'} (${testCase.why})`, () => {
      expect(isVaultGitExcludedPath(testCase.path)).toBe(testCase.excluded)
      expect(isVaultGitExcludedPath(testCase.path.split('/').join('\\'))).toBe(testCase.excluded)
    })
  }

  it('filename globs follow shared/contracts/filename-glob/cases.json', () => {
    for (const testCase of globCases.cases) {
      const matched = testCase.path.split(/[\\/]/u).filter(Boolean).some((segment) => filenameMatchesGlob(segment, testCase.pattern))
      expect(matched, testCase.name).toBe(testCase.matches)
    }
  })

  it('never commits a .gitattributes at any depth (SEC-6)', () => {
    for (const path of ['.gitattributes', 'note/.gitattributes', 'project/deep/.GitAttributes']) {
      expect(isCommittableGitStatusPath(path)).toBe(false)
      expect(committableRelativePath('/vault', `/vault/${path}`)).toBe('')
    }
    expect(isCommittableGitStatusPath('note/gitattributes.md')).toBe(true)
  })

  it('the canonical vault .gitignore ignores a .gitattributes at any depth, as git reads it', () => {
    const { root, git } = gitIgnoreRepo('poutine-exclusions-')
    const paths = ['.gitattributes', 'note/.gitattributes', 'project/deep/.gitattributes', 'note/gitattributes.md']
    for (const path of paths) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), '* filter=x\n')
    }
    const ignored = git('check-ignore', '--no-index', ...paths).stdout.trim().split('\n')
    expect(ignored).toEqual(['.gitattributes', 'note/.gitattributes', 'project/deep/.gitattributes'])
  })

  it('git check-ignore and git add -A keep nested user folders and ignore vault-root directories, in either case', () => {
    const kept = ['note/logs/standup.md', 'project/cache/plan.md', 'attachment/tmp/report.pdf', 'person/usage/x.md']
    const notIgnored = [...kept, 'note/Logs/standup.md']
    const ignored = ['logs/x', 'cache/y', 'Logs/y', 'project/deep/.GitAttributes', 'note/draft.local-backup', 'evals/.DS_Store']
    for (const ignoreCase of ['false', 'true']) {
      const { root, git } = gitIgnoreRepo('poutine-gitignore-')
      expect(git('config', 'core.ignorecase', ignoreCase).status).toBe(0)
      for (const path of [...kept, 'logs/x', 'cache/y', 'note/draft.local-backup', 'evals/.DS_Store', 'project/deep/.gitattributes']) {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), 'x\n')
      }
      const checked = git('check-ignore', '-v', '--no-index', '--', ...notIgnored, ...ignored)
      const ignoredPaths = new Set(checked.stdout.split('\n').map((line) => line.split('\t').at(-1)).filter(Boolean))
      expect([...ignoredPaths].sort(), ignoreCase).toEqual([...ignored].sort())
      expect(git('add', '-A').status).toBe(0)
      const staged = git('diff', '--cached', '--name-only').stdout.trim().split('\n').filter(Boolean).sort()
      expect(staged, ignoreCase).toEqual(['.gitignore', ...kept].sort())
    }
  })
})
