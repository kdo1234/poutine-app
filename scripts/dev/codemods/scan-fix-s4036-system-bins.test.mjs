import { describe, expect, it } from 'vitest'
import { protectedFiles, rewriteSystemBinCalls, systemBinSpecifier } from './scan-fix-s4036-system-bins.mjs'

describe('scan-fix S4036 system bins', () => {
  it('imports systemBins from the file that calls it', () => {
    expect(systemBinSpecifier('scripts/check.mjs')).toBe('./lib/systemBins.mjs')
    expect(systemBinSpecifier('scripts/dev/check.mjs')).toBe('../lib/systemBins.mjs')
    expect(systemBinSpecifier('scripts/dev/codemods/check.mjs')).toBe('../../lib/systemBins.mjs')
    expect(systemBinSpecifier('scripts/lib/check.mjs')).toBe('./systemBins.mjs')
    expect(systemBinSpecifier('scripts/lib/soak/check.mjs')).toBe('../systemBins.mjs')
    expect(systemBinSpecifier('scripts/git-hooks/commit-msg.test.mjs')).toBe('../lib/systemBins.mjs')
  })

  it('replaces a bare program and leaves the arguments and other programs', () => {
    const source = [
      "import { execFileSync, spawnSync } from 'node:child_process'",
      "const listed = execFileSync('xcrun', ['simctl', 'list'], { encoding: 'utf8' })",
      "const ran = spawnSync('sourcekit-lsp', args, { cwd, encoding: 'utf8' })",
      "spawnSync('npm', ['test'])",
      "execFileSync('node', ['-v'])",
      "execFileSync('/usr/bin/zip', ['-q', 'a.zip'])",
      '',
    ].join('\n')
    const next = rewriteSystemBinCalls(source, 'scripts/dev/check.mjs')
    expect(next.replacements).toBe(2)
    expect(next.unclassified).toEqual([])
    expect(next.text).toContain("import { sourcekitLspBin, xcrunBin } from '../lib/systemBins.mjs'")
    expect(next.text).toContain("execFileSync(xcrunBin, ['simctl', 'list'], { encoding: 'utf8' })")
    expect(next.text).toContain('spawnSync(sourcekitLspBin, args, { cwd, encoding: \'utf8\' })')
    expect(next.text).toContain("spawnSync('npm', ['test'])")
    expect(next.text).toContain("execFileSync('node', ['-v'])")
    expect(next.text).toContain("execFileSync('/usr/bin/zip', ['-q', 'a.zip'])")
    expect(rewriteSystemBinCalls(next.text, 'scripts/dev/check.mjs').replacements).toBe(0)
  })

  it('uses one sorted import, a property call, and the file quote and semicolon', () => {
    const source = [
      '#!/usr/bin/env node',
      'import { spawn, spawnSync } from "node:child_process";',
      'spawnSync(("sh"), ["-c", "true"]);',
      'child_process.execFile("swift-inspect", ["dump-concurrency", "1"]);',
      'run("nice", ["-n", "10"]);',
      'execSync("sleep 1");',
      '',
    ].join('\n')
    const next = rewriteSystemBinCalls(source, 'scripts/git-hooks/commit-msg.test.mjs')
    expect(next.replacements).toBe(2)
    expect(next.unclassified).toEqual(['scripts/git-hooks/commit-msg.test.mjs:6 sleep 1'])
    expect(next.text).toContain('import { shBin, swiftInspectBin } from "../lib/systemBins.mjs";')
    expect(next.text).toContain('spawnSync(shBin, ["-c", "true"]);')
    expect(next.text).toContain('child_process.execFile(swiftInspectBin, ["dump-concurrency", "1"]);')
    expect(next.text).toContain('run("nice", ["-n", "10"]);')
    expect(next.text).toContain('execSync("sleep 1");')
  })

  it('adds a missing binding to an existing systemBins import', () => {
    const source = [
      "import { shBin } from '../systemBins.mjs'",
      "import { spawn } from 'node:child_process'",
      "spawn('sh', ['-c', 'true'])",
      "spawn('sleep', ['1'])",
      '',
    ].join('\n')
    const next = rewriteSystemBinCalls(source, 'scripts/lib/soak/check.mjs')
    expect(next.replacements).toBe(2)
    expect(next.text).toContain("import { shBin, sleepBin } from '../systemBins.mjs'")
    expect(next.text).toContain("spawn(shBin, ['-c', 'true'])")
    expect(next.text).toContain("spawn(sleepBin, ['1'])")
  })

  it('does not rewrite a string that only mentions the call', () => {
    const source = "export const sample = \"execFileSync('ps', ['-ax'])\"\n"
    const next = rewriteSystemBinCalls(source, 'scripts/lib/check.mjs')
    expect(next.replacements).toBe(0)
    expect(next.text).toBe(source)
  })

  it('keeps the forbidden files and this codemod out of the walk', () => {
    expect(protectedFiles.has('scripts/lib/runWithTimeout.test.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/release-mac.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/dev/deny-guard.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/dev/codemods/41-c1-openai-compatible.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/check-public-export.mjs')).toBe(true)
    expect(protectedFiles.has('scripts/dev/codemods/scan-fix-s4036-system-bins.mjs')).toBe(true)
  })
})
