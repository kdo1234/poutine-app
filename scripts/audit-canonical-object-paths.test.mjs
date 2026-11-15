import { describe, expect, it } from 'vitest'
import { includedInPathScan, scanText } from './audit-canonical-object-paths.mjs'

// Old forms are assembled so this file does not spell them (object-id-canonicalization-guards).
const oldProjectId = ['proj', 'alpha'].join('_')
const oldTemplateVariable = ['doc', 'id'].join('_')

function findings(file, text) {
  return scanText(file, text).map((finding) => `${finding.line}:${finding.rule}:${finding.value}`)
}

describe('scripts/audit-canonical-object-paths.mjs (paths:check, part of the commit gate)', () => {
  it('flags a plural vault object directory and an old id prefix', () => {
    expect(findings('src/a.ts', [
      "const path = 'notes/standup.md'",
      `const id = '${oldProjectId}'`,
      "const kept = 'note/logs/standup.md'",
    ].join('\n'))).toEqual([
      `2:legacy-object-id-prefix:${oldProjectId}`,
      '1:legacy-object-directory:notes/',
    ])
  })

  it.each([
    ['a URL', "fetch('https://example.test/projects/1')"],
    ['an unversioned API route', "route('/api/projects/:key')"],
    ['a versioned API route', "route('/api/1.0/tasks/:gid')"],
    ['a GitLab v4 route', ' *   GET  /api/v4/projects/:id/issues'],
    ['a path under an API base', 'const issuesPath = `${api}/projects/${ref}/issues`'],
    ['a route after its HTTP method', ' * Listing: `GET /projects/:id/issues?scope=all`'],
  ])('leaves %s alone (a remote resource, not a vault folder)', (_label, line) => {
    expect(findings('src/a.ts', line)).toEqual([])
  })

  it('still flags a plural folder after a base that is not an API', () => {
    expect(findings('src/a.ts', 'const notePath = `${vaultRoot}/notes/a.md`')).toEqual(['1:legacy-object-directory:notes/'])
  })

  it('leaves fixture and doc paths out of the gate unless the audit is asked for them', () => {
    expect(includedInPathScan('src/components/Note.test.tsx')).toBe(false)
    expect(includedInPathScan('swift/PoutineSyncCore/Tests/PoutineSyncCoreTests/Example.swift')).toBe(false)
    expect(includedInPathScan('docs/product-roadmap.md')).toBe(false)
    expect(includedInPathScan('src/services/vault.ts')).toBe(true)
    expect(includedInPathScan('src/components/Note.test.tsx', { includeTests: true })).toBe(true)
    expect(includedInPathScan('docs/product-roadmap.md', { includeDocs: true })).toBe(true)
  })

  it('reads a bundled model chat template as the vendor\'s text, and only that file', () => {
    const template = `"template": "{{- $${oldTemplateVariable} := .Id }}"`
    expect(findings('src/config/onDeviceModelCatalog.json', template)).toEqual([])
    expect(findings('src/config/other.json', template)).toEqual([`1:legacy-object-id-prefix:${oldTemplateVariable}`])
  })
})
