import { describe, expect, it } from 'vitest'
import { gitBinSpecifier, protectedFiles, rewriteGitCalls } from './scan-fix-s4036-git.mjs'

describe('scan-fix S4036 git', () => {
  it('imports gitBin from the file that calls it', () => {
    expect(gitBinSpecifier('scripts/check.mjs')).toBe('./lib/gitBin.mjs')
    expect(gitBinSpecifier('scripts/dev/check.mjs')).toBe('../lib/gitBin.mjs')
    expect(gitBinSpecifier('scripts/dev/codemods/check.mjs')).toBe('../../lib/gitBin.mjs')
    expect(gitBinSpecifier('scripts/dev/gitlab-multiuser/check.mjs')).toBe('../../lib/gitBin.mjs')
    expect(gitBinSpecifier('scripts/lib/check.mjs')).toBe('./gitBin.mjs')
    expect(gitBinSpecifier('scripts/lib/soak/check.mjs')).toBe('../gitBin.mjs')
    expect(gitBinSpecifier('scripts/git-hooks/commit-msg.test.mjs')).toBe('../lib/gitBin.mjs')
  })

  it('replaces a bare git program and leaves the arguments', () => {
    const source = [
      "import { execFileSync, spawnSync } from 'node:child_process'",
      "const listed = execFileSync('git', ['ls-files', '*.swift'], { encoding: 'utf8' })",
      "const ran = spawnSync('git', args, { cwd, encoding: 'utf8' })",
      "spawnSync('npm', ['test'])",
      '',
    ].join('\n')
    const next = rewriteGitCalls(source, 'scripts/dev/check.mjs')
    expect(next.replacements).toBe(2)
    expect(next.unclassified).toEqual([])
    expect(next.text).toContain("import { gitBin } from '../lib/gitBin.mjs'")
    expect(next.text).toContain("execFileSync(gitBin, ['ls-files', '*.swift'], { encoding: 'utf8' })")
    expect(next.text).toContain("spawnSync(gitBin, args, { cwd, encoding: 'utf8' })")
    expect(next.text).toContain("spawnSync('npm', ['test'])")
    expect(rewriteGitCalls(next.text, 'scripts/dev/check.mjs').replacements).toBe(0)
  })

  it('turns a plain execSync git command into execFileSync and leaves shell syntax', () => {
    const plain = [
      "import { execSync } from 'node:child_process'",
      "const files = execSync('git ls-files src electron', { encoding: 'utf8' })",
      '',
    ].join('\n')
    const converted = rewriteGitCalls(plain, 'scripts/dev/codemods/check.mjs')
    expect(converted.replacements).toBe(2)
    expect(converted.unclassified).toEqual([])
    expect(converted.text).toContain("import { execFileSync } from 'node:child_process'")
    expect(converted.text).not.toContain('execSync')
    expect(converted.text).toContain("execFileSync(gitBin, ['ls-files', 'src', 'electron'], { encoding: 'utf8' })")
    expect(converted.text).toContain("import { gitBin } from '../../lib/gitBin.mjs'")

    const mixed = [
      "import { execSync } from 'node:child_process'",
      "const files = execSync('git ls-files src electron', { encoding: 'utf8' })",
      "const piped = execSync('git status | wc -l')",
      '',
    ].join('\n')
    const next = rewriteGitCalls(mixed, 'scripts/dev/codemods/check.mjs')
    expect(next.unclassified).toEqual(["scripts/dev/codemods/check.mjs:3 'git status | wc -l'"])
    expect(next.text).toContain("import { execSync, execFileSync } from 'node:child_process'")
    expect(next.text).toContain("execSync('git status | wc -l')")
  })

  it('does not rewrite a string that only mentions the call', () => {
    const source = "export const sample = \"execFileSync('git', ['ls-files'])\"\n"
    const next = rewriteGitCalls(source, 'scripts/lib/gatePasses.test.mjs')
    expect(next.replacements).toBe(0)
    expect(next.text).toBe(source)
  })

  it('keeps the codemod and the already-fixed files out of the walk', () => {
    expect(protectedFiles.has('scripts/check-public-export.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/dev/cfg-proof.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/dev/codemods/41-c1-openai-compatible.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/release-mac.mjs')).toBe(true)
  })
})
