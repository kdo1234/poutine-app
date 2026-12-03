import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs.ts'
import { gitBin } from './lib/gitBin.mjs'
import { check, importRecords, needsVerification, owedSuites, readRecord, receiptRef, record, recordGated, requiredSuites } from './platform-verify.mjs'
import { loadManifest } from './test-platforms.mjs'

const temp = useTempDirs('poutine-platform-verify-', { until: 'all' })

const manifest = {
  platforms: ['darwin', 'linux', 'win32'],
  suites: [
    { id: 'unit', darwin: 'run', linux: 'run', win32: 'run' },
    { id: 'phone', darwin: 'run', linux: { excluded: 'no phones' }, win32: { excluded: 'no phones' } },
    { id: 'nightly', landing: false, darwin: 'run', linux: 'run', win32: 'run' },
  ],
}

function repository() {
  const root = temp.make()
  const git = (...args) => execFileSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' }).trim()
  git('init', '--quiet', '-b', 'main')
  const commit = (file, text) => {
    writeFileSync(join(root, file), text)
    git('add', '-A')
    git('commit', '--quiet', '-m', file)
    return git('rev-parse', 'HEAD')
  }
  commit('code.txt', 'one\n')
  return { root, git, commit }
}

const quiet = () => {}
const passes = () => 0
const verify = (root, options = {}) => check({ cwd: root, manifest, log: quiet, ...options })
const runOn = (root, platform, run = passes, only = []) => record({ cwd: root, platform, manifest, run, only, log: quiet })

describe('one commit, three systems (PORT-2)', () => {
  it('owes each system the suites it runs, and no scheduled one', () => {
    expect(requiredSuites(manifest, 'darwin')).toEqual(['unit', 'phone'])
    expect(requiredSuites(manifest, 'linux')).toEqual(['unit'])
    expect(owedSuites(manifest, {}).map((owed) => owed.platform)).toEqual(['darwin', 'linux', 'win32'])
  })

  it('passes a commit only once all three systems have recorded it', async () => {
    const { root } = repository()
    expect(await runOn(root, 'darwin')).toBe(0)
    expect(await runOn(root, 'linux')).toBe(0)
    expect(await verify(root)).toBe(1)
    expect(await runOn(root, 'win32')).toBe(0)
    expect(await verify(root)).toBe(0)
  })

  it('asks only the systems a landing names, and refuses an unknown one', async () => {
    const { root } = repository()
    expect(await verify(root, { platforms: ['darwin'] })).toBe(1)
    expect(await runOn(root, 'darwin')).toBe(0)
    expect(await verify(root, { platforms: ['darwin'] })).toBe(0)
    expect(await verify(root)).toBe(1)
    await expect(verify(root, { platforms: ['macos'] })).rejects.toThrow(/unknown platform macos/)
  })

  it('asks again after the code changes, but not after Markdown alone', async () => {
    const { root, commit, git } = repository()
    for (const platform of manifest.platforms) await runOn(root, platform)
    const verified = git('rev-parse', 'HEAD')
    commit('notes.md', 'words\n')
    expect(await verify(root, { base: verified })).toBe(0)
    commit('code.txt', 'two\n')
    expect(await verify(root, { base: verified })).toBe(1)
    expect(needsVerification(['a.md', 'b.ts'])).toBe(true)
  })

  it('records nothing for a failing suite, and takes back an earlier pass when it fails later', async () => {
    const { root, git } = repository()
    const ref = receiptRef(git('rev-parse', 'HEAD^{tree}'), 'linux')
    expect(await runOn(root, 'linux', () => 1)).toBe(1)
    expect((await readRecord(root, ref)).passed).toEqual({})
    expect(await runOn(root, 'linux')).toBe(0)
    expect(await runOn(root, 'linux', () => 1, ['unit'])).toBe(1)
    expect((await readRecord(root, ref)).passed).toEqual({})
  })

  it('refuses uncommitted files, before a run and when a suite leaves some', async () => {
    const { root, git } = repository()
    writeFileSync(join(root, 'stray.txt'), 'x')
    expect(await runOn(root, 'linux')).toBe(2)
    git('clean', '-fq')
    expect(await runOn(root, 'linux', (cwd) => { writeFileSync(join(cwd, 'left-behind.txt'), 'x'); return 0 })).toBe(2)
    expect(await readRecord(root, receiptRef(git('rev-parse', 'HEAD^{tree}'), 'linux'))).toBeNull()
  })

  it('records what a green gate ran on the tree it gated, keeps earlier passes and leaves the rest owed', async () => {
    const { root, git } = repository()
    const ref = receiptRef(git('rev-parse', 'HEAD^{tree}'), 'darwin')
    const said = []
    const gated = (suites, commit = 'HEAD') => recordGated({ cwd: root, commit, suites, platform: 'darwin', manifest, log: (line) => said.push(line) })
    expect(await gated(['unit'])).toBe(0)
    expect(Object.keys((await readRecord(root, ref)).passed)).toEqual(['unit'])
    expect(said).toContain('macOS still owes 1: phone')
    expect(await verify(root, { platforms: ['darwin'] })).toBe(1)
    expect(await gated(['phone'])).toBe(0)
    expect(Object.keys((await readRecord(root, ref)).passed).sort()).toEqual(['phone', 'unit'])
    expect(await verify(root, { platforms: ['darwin'] })).toBe(0)
  })

  it('records nothing from a gate for another tree, a dirty checkout, or a suite this system does not owe', async () => {
    const { root, git, commit } = repository()
    const gatedTip = git('rev-parse', 'HEAD')
    commit('code.txt', 'two\n')
    const gated = (suites, commit = gatedTip) => recordGated({ cwd: root, commit, suites, platform: 'linux', manifest, log: quiet })
    expect(await gated(['unit'])).toBe(2)
    git('checkout', '--quiet', gatedTip)
    writeFileSync(join(root, 'stray.txt'), 'x')
    expect(await gated(['unit'])).toBe(2)
    git('clean', '-fq')
    expect(await gated(['phone'])).toBe(64)
    expect(await gated(['nightly'])).toBe(64)
    expect(await gated([])).toBe(64)
    for (const tree of [git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'main^{tree}')]) expect(await readRecord(root, receiptRef(tree, 'linux'))).toBeNull()
  })

  it("takes another computer's records and keeps its own", async () => {
    const here = repository()
    const there = temp.make()
    execFileSync(gitBin, ['clone', '--quiet', here.root, there])
    await runOn(here.root, 'linux')
    await runOn(there, 'darwin')
    await runOn(there, 'win32')
    expect(await importRecords({ cwd: here.root, source: there, log: quiet })).toBe(0)
    expect(await verify(here.root)).toBe(0)
    expect(here.git('for-each-ref', 'refs/platform-verify-incoming')).toBe('')
  })

  it("requires from the real list every Swift step the commit gate leaves to another system", () => {
    const real = loadManifest()
    expect(requiredSuites(real, 'darwin')).toEqual(expect.arrayContaining(['swiftformat', 'ios-simulator-build', 'mobile', 'swift-mac', 'electron']))
    for (const platform of real.platforms) {
      expect(requiredSuites(real, platform)).toEqual(expect.arrayContaining(['vitest', 'electron', 'swift-sync', 'swift-git']))
      expect(requiredSuites(real, platform)).not.toContain('performance')
    }
  })
})
