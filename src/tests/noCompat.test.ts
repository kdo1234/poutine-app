// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const repoRoot = join(import.meta.dirname, '../..')
const script = join(repoRoot, 'scripts/check-no-compat.mjs')

function run(args: string[]): { status: number; output: string } {
  try {
    return { status: 0, output: execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' }) }
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string }
    return { status: failed.status ?? 1, output: `${failed.stdout ?? ''}${failed.stderr ?? ''}` }
  }
}

/** Scans a temporary tree of `files` (path to lines) with the given allowlist. */
function scanTree(
  files: Record<string, string[]>,
  options: { allowlist?: string } = {},
): { status: number; output: string } {
  const root = temp.make('poutine-no-compat-')
  try {
    const allowlist = join(root, 'allowlist.json')
    writeFileSync(allowlist, options.allowlist ?? '[]\n')
    for (const [path, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), lines.join('\n'))
    }
    const args = ['--root', root, '--allowlist', allowlist]
    return run(args)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('no compatibility shims', () => {
  it('accepts this repo: an empty allowlist and 0 hits', () => {
    const result = run([])
    expect(result.output).toMatch(/allowlist empty, 0 hits/)
    expect(result.status).toBe(0)
  })

  it('rejects an API-compatibility string and an Alias-of label', () => {
    for (const line of [
      "export const note = 'for API compatibility'",
      "export const alias = 'Alias of read_object'",
    ]) {
      const result = scanTree({ 'src/again.ts': [line, ''] })
      expect(result.status).not.toBe(0)
      expect(result.output).toContain('compat-notice: src/again.ts')
    }
  })

  it('rejects a new shim, including a split-string alias and a shortcuts notice', () => {
    const result = scanTree({
      'src/again.ts': [
        'export function migrateSettings(raw: { provider?: string }) {',
        "  if (raw.provider === 'claude-cli') raw.provider = 'claude-code'",
        '}',
        "const aliases = { legacyCommandAlias: 'claude-code' }",
        "const split = 'legacy' + 'CommandAlias'",
        "const oldIdAliases = { 'claude-cli': 'claude-code' }",
        "export const notice = 'shortcuts changed'",
        "export const apiNote = 'for API compatibility'",
        "export const aliasNote = 'Alias of read_object'",
        '/** @deprecated use the new id */',
        'export const aliases2 = aliases',
      ],
    })
    expect(result.status).not.toBe(0)
    for (const id of ['settings-migration', 'compat-alias', 'compat-alias-split', 'old-id-alias', 'compat-notice', 'deprecated-marker']) {
      expect(result.output).toContain(`${id}: src/again.ts`)
    }
  })

  // GH1: only real test files (*.test.*, *.spec.*) are exempt; a helper in src/tests/ is code.
  it('scans a helper in src/tests, so a compat shim there fails', () => {
    const result = scanTree({
      'src/tests/objectWorkflowTestHelpers.tsx': ["const title = legacyTitle ?? 'task'", ''],
    })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('fallback-read: src/tests/objectWorkflowTestHelpers.tsx')
  })

  it('rejects a second format, an in-place table change, and a renamed-key fallback', () => {
    const result = scanTree({
      'src/again.ts': [
        "export const field = { legacyKeys: ['participants'], acceptedFormats: ['poutine.person.v1', 'poutine.person.v2'] }",
        "const name = oldTitle ?? 'task'",
        "conn.exec('ALTER TABLE tasks ADD COLUMN name')",
        'if (version >= 2) loadOld()',
      ],
      'src/tests/helper.test.ts': ["export const field = { legacyKeys: ['participants'] }", ''],
    })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/second form: src\/again\.ts/)
    expect(result.output).not.toMatch(/src\/tests\/helper\.test\.ts/)
    for (const id of ['registry-field', 'dual-format', 'fallback-read', 'alter-table', 'version-branch']) {
      expect(result.output).toContain(`${id}: src/again.ts`)
    }
  })

  it('matches identifiers, string words and structural forms, not comment or Markdown prose', () => {
    const result = scanTree({
      // Bad: compat code, whatever the comments say.
      'src/bad.ts': [
        'const legacyTitle = raw.title',
        "throw new Error('unsupported legacy format')",
        'export function migrateRows(rows: string[]) { return rows }',
        'export { current as compatCurrent }',
        'switch (raw.formatVersion) { default: break }',
        'const name = raw.name ?? raw.legacyName',
        'const oldFormat = 1',
      ],
      'python/bad.py': ['def migrate_v2(page):', '    return page', ''],
      'docs/bad.md': ['Fields: `acceptedFormats` and `ALTER TABLE` are listed.', ''],
      // Good: prose in comments, docstrings and Markdown, and the excluded folders.
      'src/good.ts': [
        '// Kept for backward compatibility with legacy vaults; older builds still read this.',
        '/*',
        ' * The deprecated migration path predates the rename.',
        ' */',
        "const url = 'https://example.com/path' // legacy oldFormat, after a string holding //",
        'const template = `a ${1}`',
      ],
      'python/good.py': ['"""Legacy pages, migration notes."""', '# deprecated wording', 'VALUE = 1', ''],
      'docs/good.md': ['A legacy migration is kept for backward compatibility. Older vaults still read.', ''],
      'docs/archive/old.md': ['acceptedFormats ALTER TABLE `@deprecated`', ''],
      'docs/audits/old.md': ['legacyKeys ALTER TABLE', ''],
    })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('second form: src/bad.ts (7)')
    for (const id of ['compat-word', 'migration-step', 'compat-reexport', 'version-branch', 'fallback-read']) {
      expect(result.output).toContain(`${id}: src/bad.ts`)
    }
    expect(result.output).toContain('migration-step: python/bad.py')
    expect(result.output).toContain('registry-field: docs/bad.md')
    expect(result.output).toContain('alter-table: docs/bad.md')
    expect(result.output).not.toMatch(/good\.(?:ts|py|md)|docs\/archive|docs\/audits/)
  })

  it('ignores look-alikes that are not a second form', () => {
    const result = scanTree({
      'src/fine.ts': [
        'const migrationBaseline = { count: 1 }',
        '// Migrate callers onto the owner.',
        'const ready = version > 0',
        'if (event.indexVersion >= waiter.version) return',
        "const legacyKeys = ['status']",
        "if (legacyKeys.length > 0) throw new Error('unsupported')",
        "export const label = 'OpenAI-compatible'",
        'for (const rootAlias of roots) return rootAlias',
        "export const pkg = '@codemirror/legacy-modes'",
        "import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'",
        "export const script = 'no-compat:check'",
        '// The index must never migrate rows.',
        '// /rest/api/<version>/...',
        '// Both sides still read/write the same file.',
        "export const current = 'poutine.watch_capture.v2'",
      ],
      'scripts/audit-object-mutation-surface.mjs': [
        "const migrationBaseline = { 'needs-migration': 1 }",
        "console.log('no legacy migration/adaptor uses')",
        "console.log('within the temporary migration baseline')",
      ],
    })
    expect(result.status).toBe(0)
    expect(result.output).toMatch(/allowlist empty, 0 hits/)
  })

  it('fails one hit in a file, and takes no baseline to excuse it', () => {
    const result = scanTree({ 'src/old.ts': ['/** @deprecated use the new id */', ''] })
    expect(result.status).not.toBe(0)
    expect(result.output).toContain('second form: src/old.ts (1)')
    expect(result.output).toContain('deprecated-marker: src/old.ts (1)')
  })

  it('reads a device restore, an audit of the old forms as no second form, by name only', () => {
    const clean = scanTree({
      'src/restore.swift': ['public struct MobileDeviceMigrationPolicy {}', 'let supportsDeviceMigrationIdentityRepair = true', ''],
      'scripts/audit-canonical-object-paths.mjs': ["const ids = ['legacy-object-id-prefix', 'legacy-chat-file-prefix', 'legacy-object-directory', 'deprecated-id-terminology']", ''],
    })
    expect(clean.output).toMatch(/allowlist empty, 0 hits/)
    expect(clean.status).toBe(0)
    const stillCaught = scanTree({
      'src/restore.swift': ['func migrateDeviceRows() {}', ''],
      'scripts/other-audit.mjs': ["const id = 'legacy-object-id-prefix'", ''],
      'scripts/audit-canonical-object-paths.mjs': ['const legacyName = 1', ''],
      'config/other.json': ['{"a":"legacy"}', ''],
    })
    expect(stillCaught.status).not.toBe(0)
    for (const file of ['src/restore.swift', 'scripts/other-audit.mjs', 'scripts/audit-canonical-object-paths.mjs', 'config/other.json']) {
      expect(stillCaught.output).toContain(`second form: ${file}`)
    }
  })

  it('rejects an allowlist that names an exception', () => {
    const result = scanTree({ 'src/clean.ts': ['export const value = 1', ''] }, { allowlist: '["src/clean.ts"]\n' })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/allowlist must be empty/)
  })
})
