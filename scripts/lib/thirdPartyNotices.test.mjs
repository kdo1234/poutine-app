import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { componentRegistry } from '../../electron/components/componentRegistry'
import { onDeviceModelCatalog } from '../../src/domain/onDeviceModels'
import { packagePathsInListing, unnoticedPackages } from '../after-pack-notices.mjs'
import { noticeModel, notOnDemandKinds, onDemandLicenses, onDemandRows, renderNotices, shippedNpmPackages, swiftPackagesWithoutText, swiftResolveDirs, thirdPartyNoticeProblems } from './thirdPartyNotices.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const repo = join(__dirname, '../..')

function fixture(files) {
  const root = temp.make('notices-')
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return root
}

describe('third-party notices', () => {
  it('ships a package with its licence text once, naming every package that shares it, and skips dev-only packages', () => {
    const root = fixture({
      'package.json': { license: 'Apache-2.0' },
      'package-lock.json': { packages: { '': {}, 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '2.0.0' }, 'node_modules/dev': { version: '1.0.0', dev: true }, 'node_modules/gone': { version: '1.0.0' } } },
      'node_modules/a/package.json': { license: 'MIT' },
      'node_modules/a/LICENSE': 'TESTBODY licence',
      'node_modules/b/package.json': { license: 'MIT' },
      'node_modules/b/LICENSE.md': 'TESTBODY licence',
      'node_modules/dev/package.json': { license: 'MIT' },
    })
    try {
      expect(shippedNpmPackages(root).map((entry) => entry.name)).toEqual(['a', 'b'])
      const text = renderNotices({ npm: shippedNpmPackages(root), native: [], swift: [], extra: [], onDemand: [{ label: 'Model', license: 'CC-BY-4.0' }] })
      expect(text.match(/TESTBODY licence/gu)).toHaveLength(1)
      expect(text).toContain('Applies to: a 1.0.0, b 2.0.0')
      expect(text).toContain('- Model: CC-BY-4.0')
      expect(text).not.toContain('node_modules/dev')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('covers this repo: every shipped npm package, the vendored licences and the app licence', () => {
    expect(thirdPartyNoticeProblems(repo)).toEqual([])
    const text = renderNotices(noticeModel(repo))
    for (const name of ['libgit2', 'zlib', 'llhttp', 'PCRE2', 'Pyodide', 'Electron']) expect(text).toContain(`- ${name} `)
    expect(text).toContain('GNU GENERAL PUBLIC LICENSE')
  })

  it('fails when package.json drops its licence, a Pyodide file is not hashed, or a vendored dependency has no entry', () => {
    const root = fixture({
      'package.json': { build: {} },
      'package-lock.json': { packages: {} },
      'scripts/learn-vendor-pyodide.sha256.json': { version: '1', files: { 'pyodide.js': 'nothash' } },
    })
    try {
      expect(thirdPartyNoticeProblems(root).join('\n')).toMatch(/"license" must be "Apache-2.0".*Pyodide pyodide\.js is not pinned by a sha256/su)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails when a pinned Swift package has no licence text, and names the directories to resolve', () => {
    const root = fixture({
      'package.json': { build: {}, license: 'Apache-2.0' },
      'package-lock.json': { packages: {} },
      'scripts/learn-vendor-pyodide.sha256.json': { version: '1', files: { 'pyodide.js': 'a'.repeat(64) } },
      'swift/Pkg/Package.swift': '// swift',
      'swift/Pkg/Package.resolved': { pins: [{ identity: 'dep-a', location: 'https://example.com/dep-a', state: { version: '1.0.0' } }, { identity: 'dep-b', location: 'https://example.com/dep-b', state: { version: '2.0.0' } }] },
      'swift/Pkg/.build/checkouts/dep-b/LICENSE': 'MIT text b',
    })
    expect(swiftPackagesWithoutText(root)).toEqual(['dep-a'])
    expect(thirdPartyNoticeProblems(root).join('\n')).toMatch(/Swift package dep-a has no licence text/u)
    expect(swiftResolveDirs(root)).toEqual([join(root, 'swift/Pkg')])
    mkdirSync(join(root, 'swift/Pkg/.build/checkouts/dep-a'), { recursive: true })
    writeFileSync(join(root, 'swift/Pkg/.build/checkouts/dep-a/LICENSE'), 'MIT text')
    expect(swiftResolveDirs(root)).toEqual([])
    expect(thirdPartyNoticeProblems(root).join('\n')).not.toMatch(/Swift package/u)
  })

  it('names an upstream licence for every downloadable or user-installed component', () => {
    const missing = componentRegistry.filter((entry) => !notOnDemandKinds.has(entry.kind) && !onDemandLicenses[entry.id]).map((entry) => entry.id)
    expect(missing).toEqual([])
    const rows = onDemandRows(componentRegistry, onDeviceModelCatalog())
    expect(rows.filter((row) => row.license === 'UNKNOWN')).toEqual([])
    expect(rows.some((row) => row.license === 'CC-BY-4.0')).toBe(true)
  })

  it('finds packed packages in an asar listing, nested ones included, and reports those with no notice', () => {
    const listing = ['/dist/index.html', '/node_modules/a/index.js', '/node_modules/@s/p/x/y.js', '/node_modules/a/node_modules/b/z.js', ['', 'node_modules', '.bin', 'tool'].join('/'), '/node_modules/rogue/i.js']
    expect(packagePathsInListing(listing)).toEqual(['node_modules/@s/p', 'node_modules/a', 'node_modules/a/node_modules/b', 'node_modules/rogue'])
    const noticed = [{ name: 'a', version: '1.0.0' }, { name: '@s/p', version: '1.0.0' }, { name: 'b', version: '1.0.0' }]
    expect(unnoticedPackages(listing, noticed, () => '1.0.0')).toEqual(['rogue@1.0.0'])
  })
})
