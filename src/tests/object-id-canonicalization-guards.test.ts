// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readScannedFiles } from './sourceFileScanner'
import learnConceptTerminologyAllowlist from '../../scripts/learn-concept-terminology-allowlist.json' with { type: 'json' }
import thirdPartyIdTerminologyAllowlist from '../../scripts/third-party-id-terminology-allowlist.json' with { type: 'json' }
import { at } from '../test/at';

const scannedRoots = ['src', 'scripts', 'electron', 'shared', 'ios/PoutineMobileCore', 'ios/PoutinePlugins', 'mac']
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.toml', '.swift', '.md'])

function readGuardFiles() {
  return readScannedFiles(scannedRoots, { sourceExtensions })
}

const markdownHeadingIdAllowlist = new Set([
  'src/components/MarkdownBodyEditor.tsx',
])

// Generated merge proof snapshot: it records every kind's real field keys.
const generatedContractAllowlist = new Set(['shared/contracts/merge/policy-snapshot.json', 'shared/contracts/merge/cases.json'])

const nativePaperRowAllowlist = new Set([
  'ios/PoutineMobileCore/Sources/PoutineMobileCore/DigitalPaperPage.swift',
])

const restoreFreshAllowlist = new Set([
  'shared/restore-contract.json',
  'src/domain/restoreContract.generated.ts',
  'swift/PoutineGitCore/Sources/PoutineGitCore/RestoreContract.generated.swift',
  'electron/gitRepoBackupStore.test.ts',
  'src/domain/objectStorage.test.ts',
  'src/services/chatVault.test.ts',
])

// The Learn pack's course text quotes real library APIs (PLAN.md §21): LangChain's `Document.page_content`
// is not an old `page_` path, so only that exact name is blanked in the generated pack before the check.
function learnPackText(file: { relativePath: string; text: string }): string {
  if (file.relativePath === 'src/learn/pack/learnPack.generated.json') return file.text.replace(/\bpage_content\b/gu, '')
  // The Ollama prompt templates copied verbatim from Ollama's manifests (item 9.2's
  // Hugging Face mappings) are third-party text: their `doc_id` is no Poutine object id.
  if (file.relativePath === 'src/config/onDeviceModelCatalog.json') return file.text.replace(/"template": "(?:[^"\\]|\\.)*"/gu, '')
  return file.text
}

// The Learn module's `study` kind has a genuine concept field of that name; the
// files that use it (patched by `npm run kind:new -- kinds/study.kind.toml`, or
// implementing Learn's own concept <-> study id conversion) are listed once in
// scripts/learn-concept-terminology-allowlist.json, shared with
// `npm run paths:check` (scripts/audit-canonical-object-paths.mjs).
const learnConceptSlugAllowlist = new Set(learnConceptTerminologyAllowlist.files)
// Third-party JSON field names (the Codex model catalog), listed once in scripts/third-party-id-terminology-allowlist.json.
const thirdPartyIdAllowlist = new Set(thirdPartyIdTerminologyAllowlist.files)

function isTestFile(relativePath: string) {
  return /\.(?:test|spec)\.[tj]sx?$/u.test(relativePath)
}

describe('object ID canonicalization guards (KIND-2, APP-2)', () => {
  it('does not reintroduce removed object ID helper names', async () => {
    const forbidden = [
      ['idPrefix', 'ForKind'].join(''),
      ['is', 'Slug', 'Id'].join(''),
      ['objectReference', 'Pattern'].join(''),
    ]
    const matches = (await readGuardFiles())
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
      .flatMap((file) => forbidden
        .filter((term) => file.text.includes(term))
        .map((term) => `${file.relativePath}: ${term}`))

    expect(matches).toEqual([])
  })

  it('does not use slug terminology in runtime code outside documented non-object exceptions', async () => {
    const term = ['sl', 'ug'].join('')
    const matches = (await readGuardFiles())
      .filter((file) => !markdownHeadingIdAllowlist.has(file.relativePath))
      .filter((file) => !nativePaperRowAllowlist.has(file.relativePath))
      .filter((file) => !generatedContractAllowlist.has(file.relativePath))
      .filter((file) => !learnConceptSlugAllowlist.has(file.relativePath))
      .filter((file) => !thirdPartyIdAllowlist.has(file.relativePath))
      .filter((file) => !isTestFile(file.relativePath))
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
      .filter((file) => new RegExp(`\\b${term}\\b`, 'iu').test(file.text))
      .map((file) => file.relativePath)

    expect(matches).toEqual([])
  })

  it('keeps old path and prefix forms isolated to fresh restore compatibility tests', async () => {
    const oldPathPattern = /(pages\/|chats\/|page_[A-Za-z0-9_-]+|proj_[A-Za-z0-9_-]+|trans_[A-Za-z0-9_-]+|doc_[A-Za-z0-9_-]+|chat_[0-9]{6}-[0-9]{6})/u
    const oldDirectoryListingPattern = /directories:\s*\[\s*["'](?:people|projects|tasks|notes|transcripts|sources|chats|papers)["']/u
    const matches = (await readGuardFiles())
      .filter((file) => !restoreFreshAllowlist.has(file.relativePath))
      .filter((file) => !isTestFile(file.relativePath))
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
      .filter((file) => oldPathPattern.test(learnPackText(file)) || (file.relativePath.includes('restore') && oldDirectoryListingPattern.test(file.text)))
      .map((file) => file.relativePath)

    expect(matches).toEqual([])
  })

  // APP-2 (panels own their state): draft and edit-state keys are keyed by object id, never by a
  // name, title or label that two objects (or a rename) can share.
  it('APP-2 does not use project names as active draft keys', async () => {
    const activeNameKeyPattern = /project:\$\{[^}\n]*(?:name|project)\b[^}\n]*\}/u
    const matches = (await readGuardFiles())
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
      .filter((file) => !isTestFile(file.relativePath))
      .filter((file) => activeNameKeyPattern.test(file.text))
      .map((file) => `APP-2 ${file.relativePath}: project draft key built from a name`)

    expect(matches).toEqual([])
  })

  /** `kind:${…name|title|label…}` templates and `'kind:' + …Name` concatenations. */
  function objectNameKeyPattern(kinds: readonly string[]) {
    const nameish = '(?:\\b(?:name|title|label|displayName)|[a-z](?:Name|Title|Label))\\b'
    const kindPrefix = `(?:${kinds.join('|')}):`
    return new RegExp(`\\b${kindPrefix}\\$\\{[^}\\n]*${nameish}[^}\\n]*\\}|['"\`]${kindPrefix}['"\`]\\s*\\+\\s*[\\w.?]*${nameish}`, 'u')
  }

  it('APP-2 recognises name-keyed object keys in every spelling', () => {
    const pattern = objectNameKeyPattern(['project', 'note'])
    expect([
      '`project:${project.name}`',
      '`project:${projectName}`',
      '`note:${note.title}`',
      "drafts['project:' + projectName]",
      '"note:" + noteTitle',
    ].filter((line) => !pattern.test(line))).toEqual([])
    expect(pattern.test('`project:${project.id}`')).toBe(false)
    expect(pattern.test('`note:${noteId}`')).toBe(false)
  })

  it('APP-2 does not key any object draft or edit state by its name, title or label', async () => {
    const kindsLine = /export type ObjectKind\s*=\s*([^\n]+)/u.exec(readFileSync('src/domain/kindTypes.generated.ts', 'utf8'))
    const kinds = kindsLine ? (at(kindsLine, 1).match(/[a-z]+/gu) ?? []) : []
    expect(kinds.length).toBeGreaterThan(10)
    const nameKeyPattern = objectNameKeyPattern(kinds)
    const files = (await readGuardFiles())
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
      .filter((file) => !isTestFile(file.relativePath))
    expect(files.length).toBeGreaterThan(1000)
    const matches = files
      .filter((file) => nameKeyPattern.test(file.text))
      .map((file) => file.relativePath)

    // No exceptions: the last one (a rename retiring a panel id derived from the old project name) is gone.
    expect(matches.map((file) => `APP-2 ${file}: object key built from a name/title/label — key panel state by object id`)).toEqual([])
  })

  it('APP-2 no id is built from the clock alone: a base36 clock reading carries a random part or a counter', async () => {
    const clockOnly = /(?:Date\.now\(\)|\.getTime\(\))\.toString\(36\)/u
    const disambiguated = /randomIdText\(|\+\+|[Cc]ounter|[Tt]ag/u
    const files = (await readGuardFiles())
      .filter((file) => !isTestFile(file.relativePath))
      .filter((file) => !file.relativePath.endsWith('object-id-canonicalization-guards.test.ts'))
    const offenders = files.flatMap((file) =>
      file.text
        .split('\n')
        .filter((line) => clockOnly.test(line) && !disambiguated.test(line))
        .map(() => `APP-2 ${file.relativePath}: id from the clock alone — add randomIdText(...) from src/domain/ids.ts`),
    )
    expect(files.length).toBeGreaterThan(1000)
    expect(offenders).toEqual([])
  })
})
