import { existsSync, readFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { sourcekitLspBin } from '../lib/systemBins.mjs'
import { socketSandbox, tool } from './daemon-test-helpers.mjs'

// Slow (kind: e2e): starts a real sourcekit-lsp and indexes swift/PoutineGitCore. Listed in scripts/lib/slowTests.mjs.
const { sockDir, stopDaemons } = socketSandbox('swiftrefs-sock-')
afterAll(stopDaemons)

// Without sourcekit-lsp the lookups show as skipped, never as passed.
const installed = existsSync(sourcekitLspBin)

describe('swiftrefs against swift/PoutineGitCore', () => {
  it('has the example symbol its lookups rely on', () => {
    const src = readFileSync('swift/PoutineGitCore/Sources/PoutineGitCore/InPlaceGitRestore.swift', 'utf8')
    expect(src, 'RestoreSymlinkWalk was renamed or removed: point this test at another public Swift type').toMatch(/public struct RestoreSymlinkWalk\b/)
  })

  // The daemon answers this before it starts sourcekit-lsp, so it needs no raised timeout.
  it.runIf(!installed)('says sourcekit-lsp is missing, for names and for --find', () => {
    for (const args of [['RestoreSymlinkWalk'], ['--find', '^restoresymlink']]) {
      const r = tool('swiftrefs').run([...args, '--package', 'swift/PoutineGitCore'], { POUTINE_SWIFTREFS_SOCK_DIR: sockDir })
      expect(r.status).toBe(1)
      expect(r.stdout).toContain(`swiftrefs: sourcekit-lsp is not installed at ${sourcekitLspBin}`)
    }
  })

  it.runIf(installed)('finds a public symbol definition and its references', () => {
    const r = tool('swiftrefs').run(['RestoreSymlinkWalk', '--package', 'swift/PoutineGitCore'], { POUTINE_SWIFTREFS_SOCK_DIR: sockDir }, 280000)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('definition: swift/PoutineGitCore/')
  }, 300000)

  it.runIf(installed)('answers several names under headers, and --find lists matching symbols with kind and line', () => {
    const run = (args) => tool('swiftrefs').run([...args, '--package', 'swift/PoutineGitCore'], { POUTINE_SWIFTREFS_SOCK_DIR: sockDir }, 280000)
    const several = run(['RestoreSymlinkWalk', 'NoSuchSwiftSymbolAtAll'])
    expect(several.status).toBe(1)
    expect(several.stdout).toContain('== RestoreSymlinkWalk\ndefinition: swift/PoutineGitCore/')
    expect(several.stdout).toContain('== NoSuchSwiftSymbolAtAll\nswiftrefs: no Swift symbol "NoSuchSwiftSymbolAtAll"')
    const hit = run(['--find', '^restoresymlink'])
    expect(hit.status).toBe(0)
    expect(hit.stdout).toMatch(/Swift symbols match \/\^restoresymlink\/i:\n {2}RestoreSymlinkWalk {2}\w+ {2}swift\/PoutineGitCore\/\S+:\d+/)
    const miss = run(['--find', 'zzNoSuchSwiftName'])
    expect(miss.status).toBe(1)
    expect(miss.stdout).toContain('no Swift symbol matches /zzNoSuchSwiftName/i')
  }, 300000)
})
