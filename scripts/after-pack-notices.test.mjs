import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  asarDevFileGap,
  ignoredPayloadSources,
  installChromiumLicences,
  missingBundledPrograms,
  missingPayloadSources,
  nodeModuleDevExclude,
  packagePathsInListing,
  unnoticedPackages,
  payloadSourceProblem,
  sourcesMissingBeforePack,
} from './after-pack-notices.mjs'

describe('afterPack payload', () => {
  const notices = 'Claude Code CLI, Codex CLI, and GitHub Copilot CLI'

  it('requires every extra source, and a checker that reads every from skips none', () => {
    const build = { extraResources: [{ from: 'mac/Host/PrivacyInfo.xcprivacy' }, 'present/file'], extraFiles: [{ from: 'missing/tool' }] }
    const exists = (path) => path !== 'missing/tool'
    expect(missingPayloadSources(build, exists)).toEqual(['missing/tool'])
    expect(ignoredPayloadSources(build, exists)).toEqual([])
    expect(payloadSourceProblem(build, exists)).toBe('afterPack: extraResources/extraFiles source missing: missing/tool')
    expect(sourcesMissingBeforePack({
      extraResources: [{ from: 'mac/ShareExtension/.build/PoutineShareExtension.appex' }, { from: 'public/learn' }],
    }, () => false)).toEqual([])
    expect(asarDevFileGap([nodeModuleDevExclude])).toBe(0)
    expect(asarDevFileGap(['src/**'])).toBe(1)
  })

  it('fails when a bundled coding-agent program or its notice is absent', () => {
    const present = [
      'node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
      'node_modules/@openai/codex-darwin-arm64/vendor/bin/codex',
      'node_modules/@github/copilot-sdk-darwin-arm64/prebuilds/darwin-arm64/copilot-runtime',
    ]
    expect(missingBundledPrograms(present, notices)).toEqual([])
    expect(missingBundledPrograms(present.slice(0, 1), 'Claude Code CLI')).toEqual(['codex', 'Codex CLI', 'copilot-runtime', 'GitHub Copilot CLI'])
  })
})

describe('packagePathsInListing', () => {
  // Found by the first real packed-app run (ledger L1310): the asar listing names scope folders as entries.
  it('does not count a scope folder as a package, and names scoped and nested packages whole', () => {
    const listing = [
      '/node_modules',
      '/node_modules/@scope',
      '/node_modules/@scope/pkg',
      '/node_modules/@scope/pkg/index.js',
      '/node_modules/plain/node_modules/inner/a.js',
      '/node_modules/.bin',
    ]
    expect(packagePathsInListing(listing)).toEqual(['node_modules/@scope/pkg', 'node_modules/plain', 'node_modules/plain/node_modules/inner'])
  })
})

describe('unnoticedPackages', () => {
  const listing = ['/node_modules/commander/package.json', '/node_modules/@scope/pkg/package.json']
  const versions = { 'node_modules/commander': '15.0.0', 'node_modules/@scope/pkg': '1.0.0' }
  const versionOf = (path) => versions[path]
  it('matches a packed package by name and version, not by its lockfile path', () => {
    const noticed = [{ name: 'katex/node_modules/commander'.replace('katex/node_modules/', ''), version: '15.0.0', path: 'node_modules/katex/node_modules/commander' }, { name: '@scope/pkg', version: '1.0.0', path: 'node_modules/@scope/pkg' }]
    expect(unnoticedPackages(listing, noticed, versionOf)).toEqual([])
  })
  it('names a packed package whose version has no notice', () => {
    const noticed = [{ name: 'commander', version: '5.1.0', path: 'node_modules/commander' }, { name: '@scope/pkg', version: '1.0.0', path: 'node_modules/@scope/pkg' }]
    expect(unnoticedPackages(listing, noticed, versionOf)).toEqual(['commander@15.0.0'])
  })
})

describe('installChromiumLicences', () => {
  const roots = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  function dirs() {
    const root = mkdtempSync(join(tmpdir(), 'after-pack-'))
    roots.push(root)
    const dist = join(root, 'dist')
    const resources = join(root, 'Resources')
    mkdirSync(dist)
    mkdirSync(resources)
    return { dist, resources }
  }
  it('copies the Chromium licences from the Electron distribution into Resources', () => {
    const { dist, resources } = dirs()
    writeFileSync(join(dist, 'LICENSES.chromium.html'), '<html>licences</html>')
    installChromiumLicences(dist, resources)
    expect(readFileSync(join(resources, 'LICENSES.chromium.html'), 'utf8')).toBe('<html>licences</html>')
  })
  it('fails the pack when the distribution has no licences file', () => {
    const { dist, resources } = dirs()
    expect(() => installChromiumLicences(dist, resources)).toThrow(/LICENSES\.chromium\.html is missing/u)
    expect(existsSync(join(resources, 'LICENSES.chromium.html'))).toBe(false)
  })
})
