// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'
import { at } from '../test/at';

// KIND-3, READ-1, READ-7 (docs/technical-guide.md#architecture-principles): a native iOS screen
// (the iPad paper editor and every other UIKit screen in the app process) finds, labels and
// checks people through the device index owner — `DigitalPaperPersonDirectory` over
// `DeviceIndexOwner`'s native reads (the same registered read-model operations the web views
// send) — never by listing the vault's person folder or reading and parsing person files itself.
// A screen that did would scan the whole directory on every lookup and drift from the one
// resolver. Creating a person may still ask whether one path is free (READ-3: `fileExists`).

/** The native screens' sources: the plugins (UIKit screens), the app target, the mobile core. */
const nativeRoots = ['ios/PoutinePlugins/Sources', 'ios/App/App/App', 'ios/PoutineMobileCore/Sources']
const skippedDirectories = new Set(['public', '.build', 'DerivedData', 'Tests'])

function swiftFilesUnder(root: string): string[] {
  const out: string[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(join(repoRoot, directory))) {
      const path = join(directory, entry)
      if (statSync(join(repoRoot, path)).isDirectory()) {
        if (!skippedDirectories.has(entry)) walk(path)
      } else if (entry.endsWith('.swift')) {
        out.push(relative('.', path).split(sep).join('/'))
      }
    }
  }
  walk(root)
  return out.sort()
}

/** A reference to the vault's person folder or a person file's path. */
const personPathPattern = /VaultObjectDirectories\.person\b|"person\/|"person"|\bperson(?:Directory|Folder|Dir)[A-Za-z]*\b|PersonDirectoryName\b/u
/** A directory listing. */
const listingPattern = /\b(?:contentsOfDirectory|enumerator|subpathsOfDirectory|subpaths)\s*\(/u
/** A file read. */
const fileReadPattern = /\b(?:String|Data)\s*\(\s*contentsOf(?:File)?\s*:|\.contents\s*\(\s*atPath\s*:|FileHandle\s*\(\s*forReadingFrom/u
/** Parsing a person file's fields (the removed `PersonResolverCandidate.fromPersonToml`). */
const personFieldParsePattern = /tomlStringValue\(\s*"(?:firstName|lastName|emails|primaryEmail|mergedIds)"|\bfromPersonToml\b/u
const functionStartPattern = /\bfunc\s|\binit\s*\(/u

type PersonFileLookup = { file: string; line: number; kind: 'lists the person folder' | 'reads a person file' | 'parses a person file' }

/** Every place `text` lists the person folder, reads a person file or parses a person's fields
 *  (a listing or read counts when the person path is named in the same function, at most 12
 *  lines before it). */
function personFileLookups(file: string, text: string): PersonFileLookup[] {
  const lines = text.split('\n')
  const hits: PersonFileLookup[] = []
  lines.forEach((line, index) => {
    if (personFieldParsePattern.test(line)) hits.push({ file, line: index + 1, kind: 'parses a person file' })
    const listing = listingPattern.test(line)
    const read = fileReadPattern.test(line)
    if (!listing && !read) return
    const window: string[] = []
    for (let cursor = index; cursor >= Math.max(0, index - 12); cursor -= 1) {
      window.push(at(lines, cursor))
      if (cursor < index && functionStartPattern.test(at(lines, cursor))) break
    }
    if (!personPathPattern.test(window.join('\n'))) return
    hits.push({ file, line: index + 1, kind: listing ? 'lists the person folder' : 'reads a person file' })
  })
  return hits
}

const editorPath = 'ios/PoutinePlugins/Sources/PoutinePlugins/PaperEditorViewController.swift'
const directoryPath = 'ios/PoutineMobileCore/Sources/PoutineMobileCore/DigitalPaperPersonDirectory.swift'
const nativeReadsPath = 'ios/PoutineMobileCore/Sources/PoutineMobileCore/DeviceIndexNativeReads.swift'

function read(path: string) {
  return readFileSync(join(repoRoot, path), 'utf8')
}

describe('iOS native screens read people through the device index owner', () => {
  const files = nativeRoots.flatMap(swiftFilesUnder)

  it('scans the native screens (the paper editors among them)', () => {
    expect(files).toContain(editorPath)
    expect(files).toContain('ios/PoutinePlugins/Sources/PoutinePlugins/FreeformPaperEditorViewController.swift')
    expect(files.length).toBeGreaterThan(40)
  })

  it('finds no native screen that lists the person folder or reads or parses person files', () => {
    expect(files.flatMap((file) => personFileLookups(file, read(file)))).toEqual([])
  })

  it('detects planted person-file lookups (mutation check of the scan)', () => {
    const planted = [
      'public func digitalPagePersonRecordURLs(repoPath: URL) -> [URL] {',
      '  let directory = repoPath.appendingPathComponent(digitalPagePersonDirectoryName)',
      '  let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []',
      '  return urls',
      '}',
      'private func personDisplayName(forId id: String) -> String? {',
      '  let url = fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.person).appendingPathComponent("\\(id).toml")',
      '  guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }',
      '  let firstName = tomlStringValue("firstName", in: text)',
      '}',
      'let candidate = PersonResolverCandidate.fromPersonToml(text, fallbackId: id)',
      'let people = FileManager.default.enumerator(at: root.appendingPathComponent("person"), includingPropertiesForKeys: nil)',
    ].join('\n')
    expect(personFileLookups('planted.swift', planted).map((hit) => [hit.line, hit.kind])).toEqual([
      [3, 'lists the person folder'],
      [8, 'reads a person file'],
      [9, 'parses a person file'],
      [11, 'parses a person file'],
      [12, 'lists the person folder'],
    ])
    // A project file read beside a person path in another function, and a create-if-absent check, are not lookups.
    const allowed = [
      'private func personFileURL(_ id: String) -> URL {',
      '  fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.person).appendingPathComponent("\\(id).toml")',
      '}',
      'private func projectDisplayName(forId id: String) -> String? {',
      '  let url = fileStore.repoPath.appendingPathComponent(VaultObjectDirectories.project).appendingPathComponent("\\(id).toml")',
      '  guard let text = try? String(contentsOf: url, encoding: .utf8) else { return nil }',
      '}',
      'while FileManager.default.fileExists(atPath: personFileURL(id).path) { id = PersonIdentity.randomPersonId() }',
    ].join('\n')
    expect(personFileLookups('allowed.swift', allowed)).toEqual([])
  })

  it('wires the paper editor to the owner and keeps the removed file-scanning APIs removed', () => {
    const editor = read(editorPath)
    expect(editor).toMatch(/DigitalPaperPersonDirectory\(reads: PoutineDeviceIndex\.owner,/u)
    expect(editor).toMatch(/private lazy var people = Self\.peopleDirectory\(/u)
    // Handwriting and typed text are resolved by the owner's resolver; labels come by id.
    expect(editor).toMatch(/await people\.resolve\(text\)/u)
    expect(editor).toMatch(/people\.displayName\(forId: id\)/u)
    expect(editor).toMatch(/people\.personExists\(assigneeId\)/u)
    const directory = read(directoryPath)
    expect(directory).toMatch(/reads\.resolvePerson\(/u)
    expect(directory).toMatch(/reads\.people\(ids:/u)
    expect(directory).toMatch(/reads\.personPage\(limit:/u)
    expect(read(nativeReadsPath)).toMatch(/op: "personTextResolution"/u)
    const sources = files.map(read).join('\n')
    for (const removed of [/\bdigitalPagePersonRecordURLs\b/u, /\bpersonLookupCandidates\b/u, /\bPersonResolver\.resolve\b/u]) {
      expect(sources).not.toMatch(removed)
    }
  })
})
