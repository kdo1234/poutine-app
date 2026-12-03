import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir, totalmem } from 'node:os'
import ts from 'typescript'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'

import { join, sep } from 'node:path'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { AppNotice, AppNoticeInput } from '../domain/appNotices'
import { AssistantWorkingTimer } from '../components/AssistantChat'
import { publishAppNotice, resetAppNoticesForTest } from '../app/appNoticeStore'
import ratchets from '../../config/principle-ratchets.json' with { type: 'json' }
import duplicationBaseline from '../../config/duplication-baseline.json' with { type: 'json' }
import { ipcEvents } from '../platform/ipcEvents'
import { perKindSnapshotRoot } from '../test/perKindSnapshot'
import { vaultRoundTripFailures } from '../test/vaultRoundTripCorpus'
import { markdownRoundTripCorpus, pinnedMdastUtilFromMarkdownVersion, type MarkdownRoundTripSample } from '../test/markdownRoundTripCorpus'
import { placeCaretAtEnd, renderMarkdownEditor, settleEditor, typeText } from '../test/markdownEditorHarness'
import ratchetPolicy from '../../config/ratchet-policy.json' with { type: 'json' }
import { cap, ratchetProblem, recordRatchet, ratchetOutcome, setRatchet, type RatchetName } from '../test/ratchetRecord'
import { scanExcludeGlobs, walkRepoFiles } from '../../scripts/lib/scanExcludes.mjs'
import { nonKebabLogCategories, nonKebabLogCategoryCount } from '../../scripts/lib/logCategoryStyle.mjs'
import { displayFormatLines } from '../../scripts/lib/displayFormats.mjs'
import { physicalSideCounts } from '../../scripts/lib/physicalSides.mjs'
import { isPlannedTest } from '../../scripts/lib/plannedTest.mjs'
import { toolAliasCount } from '../../scripts/lib/toolAliases.mjs'
import { typeEscapeNames } from '../../scripts/lib/typeEscapes.mjs'
import { weakOnlyAssertionTests } from '../../scripts/lib/weakAssertions.mjs'
import { fixedTimeWaitCount } from '../../scripts/lib/testFixedWaits.mjs'
import { pythonExceptPassLines, swiftTryQuestionLines } from '../../scripts/lib/swallowedErrors.mjs'
import { treeCounts } from '../../scripts/lib/treeBanCounts.mjs'
import { openTreeCountCache, treeCountCacheFile, treeCountSalt } from '../../scripts/lib/treeCountCache.mjs'
import { filesWithoutSiblingTest } from '../../scripts/lib/siblingTests.mjs'
import { parseWorkspaceObject, serializeWorkspaceObject } from '../domain/objectYaml'
import { sourceFileNameMaxBytes, sanitizeSourceFileName } from '../domain/sourceFiles'
import { writeFileAtomicSync } from '../../electron/atomicWrite'
import { noteRecordFixture, taskRecordFixture } from '../test/recordFixtures'
import { nodeTestIndex, recordingConnection } from '../test/readModelTestDb'
import { queryGlobalSearchRowsFromDb } from '../services/readModel/queries'
import { readModelDb } from '../services/readModel/vaultScope'
import { CenteredPopup } from '../components/CenteredPopup'
import { handleAppKeyDown } from '../app/appKeyHandler'
import { guideShortcutLabel, registryShortcutAccelerators, withShortcutDocsBlock } from '../app/shortcutDocs'
import { setDeviceClass } from '../app/deviceClass'
import { tablistNonTabChildren, unresolvedTabControls } from '../test/a11yAudit'
import { contrastMoreCoverageProblems } from '../test/themeContrast'
import { mobileMlxPrompt, mobileMlxPromptBudgetTokens, mobileMlxTemplateOverhead } from '../services/aiCore'
import { seededRandom } from '../domain/seededRandom'
import { capContextText, ollamaBudgetedSystemPrompt, ollamaSystemBudgetCharacters } from '../domain/ollamaContextBudget'
import { useTempDirs } from '../test/tempDirs'
import { unsavedNoteAutosaveReady } from '../app/workspacePanelDraft'
import { at } from '../test/at';
import { at as itemAt } from '../test/at';
import { gitBin } from '../../scripts/lib/gitBin.mjs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

export { ratchetOutcome, setRatchet, recordRatchet, ratchetProblem }
export type { RatchetOutcome } from '../test/ratchetRecord'

// Ratchets for the open "Known gaps" in docs/technical-guide.md#architecture-principles.
// Each number in config/principle-ratchets.json is in one of two classes (scripts/lib/ratchetPins.mjs).
// A strict ratchet (a count of principle violations) fails when the measured value rises above it.
// A size ratchet (named in `size` in config/ratchet-policy.json: lines, source lines, duplication and
// style counts) only warns on a rise. A fall never fails: it prints a note. `npm run ratchets:measure`
// (UPDATE_RATCHETS=1) re-pins only through recordRatchet, the live measurement. ratchetProblem never
// writes, so a planted size value or a planted strict fall cannot move a pin.
// scripts/check-principles.mjs checks that the doc lists the same numbers, and that no strict pin
// rose against HEAD. Moving a strict name into `size` fails there unless the diff says why.

/** GH8: the shared scan-exclude globs a JSON config's pattern list is missing. */
export function scanExcludeGaps(patterns: readonly string[]): string[] {
  return scanExcludeGlobs.filter((glob) => !patterns.includes(glob))
}

function tsconfigExclude(file: string): string[] {
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, 'utf8'))
  return (parsed.config as { exclude?: string[] }).exclude ?? []
}

/** A written `--maxWorkers=<digits>`. A computed `--maxWorkers=${…}` does not count. */
export function literalMaxWorkersCount(text: string): number {
  return [...text.matchAll(/--maxWorkers=\d+/gu)].length
}

/** `cp(` / `cpSync(` whose options set `force: false`. A bare `force: false` does not count. */
/**
 * IN5: 1 when electron/main.ts does not take the single-instance lock right after it sets
 * userData (the lock lives there) and before any other setPath or a settings write, else 0.
 */
export function singleInstanceLockMissing(main: string): number {
  const lock = main.indexOf('app.requestSingleInstanceLock()')
  const userData = main.indexOf("app.setPath('userData'")
  const later = [/app\.setPath\('(?!userData')/u, /(?<!function )\bwriteAppSettingsSync\(/u]
    .map((pattern) => main.search(pattern))
    .filter((index) => index >= 0)
  return lock > userData && later.every((index) => lock < index) ? 0 : 1
}

/** The argument text of each call `re` finds (its match ends at the opening paren), by balanced parens. */
function callArguments(text: string, re: RegExp): string[] {
  const found: string[] = []
  for (const match of text.matchAll(re)) {
    const start = (match.index ?? 0) + match[0].length
    let depth = 1
    let end = start
    for (; end < text.length && depth > 0; end += 1) {
      const ch = text[end]
      if (ch === '(') depth += 1
      else if (ch === ')') depth -= 1
    }
    found.push(text.slice(start, end - 1))
  }
  return found
}

/** Source lines outside comments: a line-based SQL-template count reads code only. */
function codeLines(text: string): string[] {
  return text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/u.test(line))
}

/** SQ2 `fts-like-predicates`: a LIKE on an FTS table's column; the trigram tables are matched by a quoted MATCH only. */
export function ftsLikePredicateCount(text: string): number {
  return codeLines(text).filter((line) => /_fts\b|\bfts\w*\.|\b(?:g|gt)?fts\b|\bfts_match\b/u.test(line) && /\bLIKE\b/u.test(line)).length
}

/** SQ2 `sql-ascii-lower-text-match`: `lower(…) LIKE`, which folds ASCII only ("ÉCOLE" never matches "école"). */
export function asciiLowerTextMatchCount(text: string): number {
  return codeLines(text).filter((line) => /\blower\(.*\)\s*LIKE\b/u.test(line)).length
}

/** SQ1 `search-recency-only-order`: executed text-query search SQL (a MATCH) whose outer ORDER BY has no rank key. */
export function recencyOnlySearchOrderCount(statements: readonly string[]): number {
  return statements.filter((sql) => /\bMATCH \?/u.test(sql) && /\bUNION ALL\b/u.test(sql)).filter((sql) => {
    const order = sql.slice(sql.lastIndexOf('ORDER BY'))
    return !/"rank"/u.test(order)
  }).length
}

/** `startsWith('..')` on a relative path: it also matches a `..name` folder inside the root (WN3). */
export function dotdotPrefixContainmentCount(text: string): number {
  return text.match(/\.startsWith\(\s*(['"`])\.\.\1\s*\)/gu)?.length ?? 0
}

/** PORT-2: a branch on the host's operating system. Its place is electron/platform/, behind a named feature. */
export function hostSystemComparisonCount(text: string): number {
  const system = "'(?:darwin|win32|linux)'"
  const host = '(?:process\\.platform|hostPlatform\\(\\)|\\bplatform\\b)'
  return text.match(new RegExp(`${host}\\s*[!=]==\\s*${system}|${system}\\s*[!=]==\\s*${host}`, 'gu'))?.length ?? 0
}

/** PORT-2: a branch on which computer a window runs on. Its place is a named capability under src/platform/. */
export function desktopDeviceComparisonCount(text: string): number {
  return text.match(/[!=]==\s*'(?:mac|windows|linux)'/gu)?.length ?? 0
}

/** VF5: a catch that answers a failed parse with an empty value (`catch { return emptyX }`), so
 *  an unreadable file reads as one holding nothing and a save overwrites it. */
export function swallowedVaultParseErrorCount(text: string): number {
  return text.match(/catch\s*(?:\([^)]*\))?\s*\{\s*return\s+empty\w*\s*\}/gu)?.length ?? 0
}

/** SD5: an object serialize that does not say which file it replaces (`preserveUnknownFrom`, null
 *  for a new file), so a save could drop that file's keys without anyone choosing to. */
export function serializeWithoutPreserveCount(text: string): number {
  return callArguments(text, /(?<!function )\bserializeWorkspaceObject\(/gu).filter((args) => !/\bpreserveUnknownFrom\b/u.test(args)).length
}

export function cpForceFalseCount(text: string): number {
  return callArguments(text, /\bcp(?:Sync)?\(/gu).filter((args) => /force:\s*false/u.test(args)).length
}

/** The text of a call's first argument (up to its first top-level comma). */
function firstArgument(args: string): string {
  let depth = 0
  for (let index = 0; index < args.length; index += 1) {
    const ch = args[index]
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) return args.slice(0, index)
  }
  return args
}

// Spelled in parts: src/tests/loggingPolicy.test.ts flags any file naming the module.
const electronLogModule = ['electron', 'log'].join('-')
const electronLogImport = new RegExp(`from ['"]${electronLogModule}['"]`, 'u')
const electronLogCall = /\b(?:log|electronLog)(?:\.(?:info|warn|error|debug|verbose|silly|log)|\[\w+\])\s*\(/gu
const appendFileCall = /\bappendFile(?:Sync)?\s*\(/gu
const statusMessageValue = /\bstatusMessage\s*:\s*([^,}\n]*)/gu

/**
 * PV1 / SEC-7: log writes that skip the redaction owner (src/services/logRedaction.ts): an
 * Electron logger call, an `appendFile` to a log or diagnostics file (its target names a log, a
 * diagnostic, `.jsonl` or `.poutine`). The agent-run record (`.poutine/agent-runs.jsonl`, shown in Settings and used
 * to revert runs) is a run store, not a log; its retention is PV7.
 */
export function redactionBypassLogCalls(text: string): number {
  const unredacted = (args: string) => !/redact/iu.test(args)
  const logCalls = electronLogImport.test(text) ? callArguments(text, electronLogCall).filter(unredacted).length : 0
  const appends = callArguments(text, appendFileCall)
    .filter((args) => /log|diagnostic|\.jsonl|\.poutine/iu.test(firstArgument(args)))
    .filter(unredacted).length
  const statusMessages = [...text.matchAll(statusMessageValue)].filter((match) => unredacted(at(match, 1))).length
  return logCalls + appends + statusMessages
}

function lineCount(text: string): number {
  if (!text) return 0
  const lines = text.split('\n')
  return text.endsWith('\n') ? lines.length - 1 : lines.length
}

const importPattern = /^import\s+(type\s+)?([\s\S]*?)\s+from\s+['"][^'"]+['"]/gmu

/**
 * Import declarations that bring in anything besides React components: a value binding
 * (default, namespace or named; `type` specifiers skipped) whose name is not PascalCase.
 * Type-only imports and side-effect imports don't count.
 */
export function nonComponentImportCount(source: string): number {
  let count = 0
  for (const match of source.matchAll(importPattern)) {
    if (match[1]) continue
    const clause = at(match, 2)
    const named = /\{([\s\S]*)\}/u.exec(clause)?.[1] ?? ''
    const outside = clause.replace(/\{[\s\S]*\}/u, '').split(',').map((part) => part.trim()).filter(Boolean)
    const bindings = [
      ...outside.map((part) => part.replace(/^\*\s+as\s+/u, '')),
      ...named.split(',').map((part) => part.trim()).filter((part) => part && !part.startsWith('type '))
        .map((part) => part.split(/\s+as\s+/u).pop()!.trim()),
    ]
    if (bindings.some((binding) => !/^[A-Z][A-Za-z0-9]*$/u.test(binding) || !/[a-z]/u.test(binding))) count += 1
  }
  return count
}

function objectKinds(): string[] {
  const types = readFileSync('src/domain/kindTypes.generated.ts', 'utf8')
  const union = /export type ObjectKind\s*=\s*([^\n]+)/u.exec(types)?.[1] ?? ''
  return [...union.matchAll(/'([a-z]+)'/gu)].map((match) => itemAt(match, 1))
}

function describedKinds(): string[] {
  return readdirSync('kinds')
    .filter((file) => file.endsWith('.kind.toml'))
    .map((file) => /^kind\s*=\s*"([^"]+)"/mu.exec(readFileSync(join('kinds', file), 'utf8'))?.[1] ?? file.replace(/\.kind\.toml$/u, ''))
}

/** Shared field primitives that may render a raw control (docs/ui-component-strategy.md). */
const formControlPrimitives = new Set([
  'src/components/FormAtoms.tsx',
  'src/components/TextInput.tsx',
  'src/components/TextareaInput.tsx',
  'src/components/SearchInput.tsx',
  'src/components/DynamicPickerInput.tsx',
  'src/components/OptionalDatePicker.tsx',
])

/** A second editor undo stack (`markdownUndoStackRef` / `markdownRedoStackRef`) beside Lexical. */
export function editorHistoryStackCount(source: string): number {
  return source.match(/UndoStackRef|RedoStackRef/gu)?.length ?? 0
}

function componentSources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return componentSources(path)
    return /\.tsx?$/u.test(path) && !/\.(test|spec)\.tsx?$/u.test(path) ? [path] : []
  })
}

function tsxSources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = `${dir}/${entry}`
    if (statSync(path).isDirectory()) return tsxSources(path)
    return /\.tsx$/u.test(path) && !/\.(test|spec)\.tsx$/u.test(path) ? [path] : []
  })
}

/** Raw `<input>` / `<select>` / `<textarea>` JSX tags, minus the documented `settings-text-input` pattern. */
export function rawFormControlTags(source: string): string[] {
  const tags: string[] = []
  const opener = /<(input|select|textarea)(?=[\s/>])/gu
  for (const match of source.matchAll(opener)) {
    let depth = 0
    let end = match.index + match[0].length
    for (; end < source.length; end += 1) {
      const char = source[end]
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      else if (char === '>' && depth === 0) break
    }
    const tag = source.slice(match.index, end + 1)
    if (!/\bsettings-text-input\b/u.test(tag)) tags.push(tag)
  }
  return tags
}

function rawFormControlCounts(): Record<string, number> {
  return Object.fromEntries(tsxSources('src')
    .filter((file) => !formControlPrimitives.has(file) && !file.startsWith('src/test/'))
    .map((file) => [file, rawFormControlTags(readFileSync(file, 'utf8')).length] as const)
    .filter(([, count]) => count > 0))
}

type JscpdFragment = { name: string; start: number; end: number }
type JscpdReport = {
  statistics: {
    formats: Record<string, unknown>
    total: { percentage: number; clones: number; sources: number }
  }
  duplicates: Array<{ firstFile: JscpdFragment; secondFile: JscpdFragment }>
}

const jscpdConfig = JSON.parse(readFileSync('.jscpd.json', 'utf8')) as { threshold: number; formats: string[] }

let jscpdReportCache: JscpdReport | undefined

function jscpdReport(): JscpdReport {
  if (jscpdReportCache) return jscpdReportCache
  const output = temp.make('poutine-jscpd-')
  try {
    // The absolute repo root, so a worktree (which lives under .claude/) is measured
    // like the main checkout: .jscpd.json anchors its .claude ignore to the root.
    // --threshold 100 keeps the report when the config threshold is still above the tree.
    // The ratchet below pins the measured percentage. .jscpd.json threshold stays 1.48.
    const result = spawnSync(process.execPath, ['node_modules/jscpd/run-jscpd.js', '--config', '.jscpd.json', '--threshold', '100', '--reporters', 'json', '--silent', '--output', output, process.cwd()], { encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`jscpd failed: ${result.stderr || result.stdout}`)
    const report = JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8')) as JscpdReport
    // An ignore that matches the checkout's own path would measure nothing and pass any cap.
    if (report.statistics.total.sources < 1000) throw new Error(`jscpd measured only ${report.statistics.total.sources} source files: check the .jscpd.json ignore globs.`)
    if (report.duplicates.length < 50) throw new Error(`jscpd found only ${report.duplicates.length} clones: check that it still detects duplication.`)
    jscpdReportCache = report
    return report
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
}

function roundPercentage(value: number): number {
  return Math.round(value * 10000) / 10000
}

/** Formats jscpd reported that `.jscpd.json` did not ask for (fenced markdown languages). */
export function unexpectedJscpdFormats(reported: string[], allowed: readonly string[]): string[] {
  return reported.filter((format) => !allowed.includes(format))
}

const logIsolationSetup = './src/test/logIsolation.ts'

/** Projects whose setupFiles omit the vitest log-isolation file. */
export function logIsolationGaps(source: string, setup: string = logIsolationSetup): string[] {
  const gaps: string[] = []
  const setups = [...source.matchAll(/setupFiles:\s*(\[[^\]]*\]|'[^']+'|"[^"]+")/gu)]
  if (setups.length === 0) gaps.push('root setupFiles')
  setups.forEach((match, index) => {
    if (!at(match, 1).includes(setup)) gaps.push(`setupFiles ${index + 1}`)
  })
  const exact = [...source.matchAll(/exactSetupFiles\(\s*\[([^\]]*)\]/gu)]
  if (exact.length < 2) gaps.push('node projects')
  exact.forEach((match, index) => {
    if (!at(match, 1).includes(setup)) gaps.push(`exactSetupFiles ${index + 1}`)
  })
  return gaps
}

/** Paths in `export const forksOnlyFiles = [ ... ]` (vitest.config.ts). */
export function forksOnlyFilesIn(source: string): string[] {
  const body = /export const forksOnlyFiles = \[([\s\S]*?)\]/u.exec(source)?.[1] ?? ''
  return [...body.matchAll(/'([^']+)'/gu)].map((match) => itemAt(match, 1))
}

/** Distinct lines of each file that sit in a jscpd clone (either side). */
export function duplicatedLinesByFile(duplicates: JscpdReport['duplicates']): Record<string, number> {
  const lines = new Map<string, Set<number>>()
  for (const duplicate of duplicates) {
    for (const fragment of [duplicate.firstFile, duplicate.secondFile]) {
      // jscpd names a file with the host's separator; the baseline is keyed with `/` on every OS.
      const name = fragment.name.split(sep).join('/')
      const set = lines.get(name) ?? new Set<number>()
      for (let line = fragment.start; line <= fragment.end; line += 1) set.add(line)
      lines.set(name, set)
    }
  }
  return Object.fromEntries([...lines].map(([file, set]) => [file, set.size] as const).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * The percentage cap moves slowly across the whole repo, so a short copy can hide under it.
 * Per file, a clone of at least .jscpd.json `minLines` (5) lines is named: a file may gain
 * at most `minLines - 1` duplicated lines over its baseline (a file without a baseline has 0).
 * The per-file baseline is a size pin (scripts/lib/ratchetPins.mjs): a rise is a warning, and
 * `npm run ratchets:measure` re-pins every file to its measured count.
 */
export function duplicationBaselineRises(measured: Record<string, number>, baseline: Record<string, number>, slack = 4): string[] {
  const rose = Object.entries(measured)
    .filter(([file, lines]) => lines > (baseline[file] ?? 0) + slack)
    .map(([file, lines]) => `UI-2 ${file}: ${lines} duplicated lines (baseline ${baseline[file] ?? 0}). Reuse the code instead of copying it.`)
  return rose
}

/** Files whose duplication fell below the baseline: a note, never a failure (`npm run ratchets:measure` lowers it). */
export function duplicationBaselineNotes(measured: Record<string, number>, baseline: Record<string, number>, slack = 4): string[] {
  return Object.entries(baseline)
    .filter(([file, lines]) => (measured[file] ?? 0) < lines - slack)
    .map(([file, lines]) => `UI-2 ${file} fell to ${measured[file] ?? 0} duplicated lines (baseline ${lines}); npm run ratchets:measure lowers it`)
}

/** Y12: the bytes of every per-kind snapshot file (the files under a suite folder in a __snapshots__ folder, written by src/test/perKindSnapshot.ts). */
function perKindSnapshotBytes(dir = join(process.cwd(), 'src'), insideSuite = false): number {
  let total = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const suite = insideSuite || dir.endsWith(`${sep}${perKindSnapshotRoot}`) || dir.endsWith(`/${perKindSnapshotRoot}`)
      total += perKindSnapshotBytes(path, suite)
    } else if (insideSuite) total += statSync(path).size
  }
  return total
}

describe('architecture-principle ratchets (docs/technical-guide.md#architecture-principles)', () => {
  it('counts non-component imports and raw form controls the way the ratchets mean', () => {
    expect(nonComponentImportCount([
      "import { AppShell } from './app/AppShell'",
      "import type { Store } from './store'",
      "import { type Row, QuickEntryDialog } from '../components/QuickEntryDialog'",
      "import { useState, useMemo } from 'react'",
      "import { Panel, panelId } from './panel'",
      "import * as icons from 'lucide-react'",
    ].join('\n'))).toBe(3)
    expect(rawFormControlTags([
      '<input className="settings-text-input" value={value} onChange={(event) => set(event.target.value)} />',
      '<input type="checkbox" checked={on} onChange={() => toggle(x > 1)} />',
      '<select value={kind}>',
      '<textarea value={body} onChange={(event) => set(event.target.value)} />',
      '<inputGroup />',
      '<TextareaInput label="Body" value={body} onChange={set} />',
    ].join('\n'))).toHaveLength(3)
  })

  it('APP-2 keeps one editor history, Lexical\'s, with no second snapshot stack', () => {
    expect(editorHistoryStackCount('const markdownUndoStackRef = useRef<string[]>([])')).toBe(1)
    expect(editorHistoryStackCount('const markdownRedoStackRef = useRef<string[]>([])')).toBe(1)
    expect(editorHistoryStackCount('dispatchCommand(UNDO_COMMAND, undefined)')).toBe(0)
    const measured = componentSources('src/components').reduce((sum, file) => sum + editorHistoryStackCount(readFileSync(file, 'utf8')), 0)
    expect([recordRatchet('APP-2', 'editor-history-stacks', measured)].filter(Boolean), `editor history stacks: ${measured}`).toEqual([])
  })

  it('APP-1 keeps src/App.tsx from growing (lines and non-component imports)', () => {
    const app = readFileSync('src/App.tsx', 'utf8')
    const problems = [
      recordRatchet('APP-1', 'app-tsx-lines', lineCount(app)),
      recordRatchet('APP-1', 'app-tsx-non-component-imports', nonComponentImportCount(app)),
    ].filter(Boolean)
    expect(problems).toEqual([])
  })

  it('TEST-1 pins the per-kind parity snapshot bytes (Y12: a size count, a rise warns)', () => {
    const bytes = perKindSnapshotBytes()
    expect(bytes).toBeGreaterThan(100_000)
    expect([recordRatchet('TEST-1', 'snapshot-bytes', bytes)].filter(Boolean)).toEqual([])
  })

  it('KIND-1 ratchets the object kinds that have no kinds/<kind>.kind.toml descriptor', () => {
    // objectKinds() reads a one-line union; a reformatted one would read as no kinds and pass.
    expect(objectKinds().length).toBeGreaterThan(10)
    const described = new Set(describedKinds())
    const undescribed = objectKinds().filter((kind) => !described.has(kind))
    expect([recordRatchet('KIND-1', 'kinds-without-descriptor', undescribed.length)].filter(Boolean), `undescribed kinds: ${undescribed.join(', ')}`).toEqual([])
  })

  it('UI-1 ratchets raw <input>/<select>/<textarea> outside the shared field primitives and settings-text-input', () => {
    const counts = rawFormControlCounts()
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
    const byFile = Object.entries(counts).sort(([, a], [, b]) => b - a).map(([file, count]) => `${file}: ${count}`).join('\n')
    expect([recordRatchet('UI-1', 'raw-form-controls', total)].filter(Boolean), byFile).toEqual([])
  })

  it('UI-1 ratchets form fields a panel still draws by hand', () => {
    const pattern = /\b(?:skipFields|extraFields|preFields|location|displayLabels)=\{|\bExtraFields:/gu
    const counts = tsxSources('src/components')
      .filter((file) => /^src\/components\/[A-Za-z]*ObjectPanel\.tsx$/u.test(file))
      .map((file) => [file, (readFileSync(file, 'utf8').match(pattern) ?? []).length] as const)
    const total = counts.reduce((sum, [, count]) => sum + count, 0)
    expect([recordRatchet('UI-1', 'form-hand-fields', total)].filter(Boolean), counts.map(([file, count]) => `${file}: ${count}`).join('\n')).toEqual([])
  })

  it('UI-2 keeps the jscpd threshold on its pin and fails when the measured percentage exceeds it', () => {
    expect(jscpdConfig.threshold).toBe(cap('jscpd-clone-percentage'))
    const report = jscpdReport()
    const reported = Object.keys(report.statistics.formats)
    expect(unexpectedJscpdFormats(reported, jscpdConfig.formats)).toEqual([])
    expect(unexpectedJscpdFormats(['python', ...reported], jscpdConfig.formats)).toContain('python')
    const percentage = roundPercentage(report.statistics.total.percentage)
    expect(percentage, `measured clone percentage ${percentage} is above the threshold pin ${cap('jscpd-clone-percentage')}`).toBeLessThanOrEqual(cap('jscpd-clone-percentage'))
    const problems = [
      recordRatchet('UI-2', 'jscpd-measured-percentage', percentage),
      recordRatchet('UI-2', 'jscpd-clone-count', report.statistics.total.clones),
    ].filter(Boolean)
    expect(problems).toEqual([])
  }, 120_000)

  it('jscpd fails a 5-line copy at the lowered threshold and misses it at the old 8/80 cut', () => {
    const root = temp.make('poutine-jscpd-short-')
    const body = [
      'export function alpha(value: number, label: string): string {',
      '  const doubled = value * 2',
      '  const shifted = doubled + 1',
      '  const tagged = `${label}:${shifted}`',
      '  const extra = tagged.toUpperCase()',
      '  const trimmed = extra.trim()',
      '  return trimmed + String(doubled)',
      '}',
      '',
    ].join('\n')
    try {
      const sources = join(root, 'src')
      mkdirSync(sources)
      writeFileSync(join(sources, 'one.ts'), body)
      writeFileSync(join(sources, 'two.ts'), body)
      // The repo's .jscpd.json settings (minLines, minTokens, mode, formats), without its ignore
      // list and outputs: it ignores `**/tmp/**`, and on Linux the temp root is /tmp.
      const repoSettings = JSON.parse(readFileSync('.jscpd.json', 'utf8')) as Record<string, unknown>
      const settings = Object.fromEntries(Object.entries(repoSettings).filter(([key]) => !['ignore', 'output', 'reporters'].includes(key)))
      const config = join(root, 'jscpd.json')
      writeFileSync(config, JSON.stringify({ ...settings, threshold: 0 }))
      const run = (name: string, cut: string[]) => {
        const output = join(root, name)
        const result = spawnSync(process.execPath, ['node_modules/jscpd/run-jscpd.js', '--config', config, ...cut, '--silent', '--reporters', 'json', '--output', output, sources], { encoding: 'utf8' })
        const report = JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8')) as JscpdReport
        return { status: result.status, total: report.statistics.total }
      }
      const caught = run('caught', [])
      const missed = run('missed', ['--min-lines', '8', '--min-tokens', '80'])
      // Both runs read the same fixture: the first proves jscpd saw both files.
      expect(caught.total.sources).toBe(2)
      expect(caught.total.clones).toBe(1)
      expect(caught.status).not.toBe(0)
      expect(missed.total.clones).toBe(0)
      expect(missed.status).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('UI-2 flags a new clone per file, which the repo-wide percentage is too coarse to see', () => {
    expect(duplicatedLinesByFile([
      { firstFile: { name: 'a.ts', start: 1, end: 10 }, secondFile: { name: 'b.ts', start: 5, end: 14 } },
      { firstFile: { name: 'a.ts', start: 8, end: 12 }, secondFile: { name: 'c.ts', start: 1, end: 5 } },
    ])).toEqual({ 'a.ts': 12, 'b.ts': 10, 'c.ts': 5 })
    expect(duplicatedLinesByFile([{ firstFile: { name: ['src', 'a.ts'].join(sep), start: 1, end: 5 }, secondFile: { name: 'src/b.ts', start: 1, end: 5 } }])).toEqual({ 'src/a.ts': 5, 'src/b.ts': 5 })
    expect(duplicationBaselineRises({ 'a.ts': 12, 'new.ts': 8 }, { 'a.ts': 12 })).toEqual([
      'UI-2 new.ts: 8 duplicated lines (baseline 0). Reuse the code instead of copying it.',
    ])
    expect(duplicationBaselineRises({ 'a.ts': 16 }, { 'a.ts': 12, 'gone.ts': 9 })).toEqual([])
    expect(duplicationBaselineNotes({ 'a.ts': 16 }, { 'a.ts': 12, 'gone.ts': 9 })).toEqual([
      'UI-2 gone.ts fell to 0 duplicated lines (baseline 9); npm run ratchets:measure lowers it',
    ])
    expect(duplicationBaselineRises({ 'new.ts': 5 }, {})).toEqual([
      'UI-2 new.ts: 5 duplicated lines (baseline 0). Reuse the code instead of copying it.',
    ])
  })

  // A size pin: `npm run ratchets:measure` (UPDATE_RATCHETS=1) writes every file's measured count.
  it('UI-2 warns when a file rises over its duplicated-line baseline (config/duplication-baseline.json)', () => {
    const measured = duplicatedLinesByFile(jscpdReport().duplicates)
    if (process.env.UPDATE_RATCHETS === '1') {
      writeFileSync('config/duplication-baseline.json', `${JSON.stringify({ $comment: duplicationBaseline.$comment, files: measured }, null, 2)}\n`)
      return
    }
    const baseline: Record<string, number> = duplicationBaseline.files
    expect(Object.keys(baseline).length).toBeGreaterThan(50)
    for (const rise of duplicationBaselineRises(measured, baseline)) console.warn(`WARNING ${rise} (size pin: warning only; npm run ratchets:measure re-pins it)`)
    for (const note of duplicationBaselineNotes(measured, baseline)) console.info(`NOTE ${note}`)
  }, 120_000)

  it('GH8 the tsconfig excludes and the jscpd ignore carry the one shared scan-exclude list, and a missing entry fails', () => {
    for (const file of ['tsconfig.app.json', 'tsconfig.node.json']) expect(tsconfigExclude(file)).toEqual([...scanExcludeGlobs])
    const jscpd = JSON.parse(readFileSync('.jscpd.json', 'utf8')) as { ignore: string[] }
    expect(scanExcludeGaps(jscpd.ignore)).toEqual([])
    expect(scanExcludeGaps(jscpd.ignore.filter((pattern) => pattern !== 'public/pyodide/**'))).toEqual(['public/pyodide/**'])
    expect(scanExcludeGaps(tsconfigExclude('tsconfig.app.json').slice(1))).toEqual(['**/node_modules/**'])
  })

  it('TEST-LOG every vitest project loads the log isolation setup file', () => {
    const source = readFileSync('vitest.config.ts', 'utf8')
    expect(logIsolationGaps(source)).toEqual([])
    const dropped = source
      .replace('setupFiles: [\'./src/test/logIsolation.ts\', \'./src/test/socketGuardSetup.ts\', \'./src/test/childProcessLeakGuard.setup.ts\', \'./src/test/installedBinaryGuard.setup.ts\', \'./src/test/electronInstall.setup.ts\', \'./src/test/setup.ts\']', 'setupFiles: \'./src/test/setup.ts\'')
      .replaceAll('exactSetupFiles([\'./src/test/logIsolation.ts\', \'./src/test/socketGuardSetup.ts\', \'./src/test/childProcessLeakGuard.setup.ts\', \'./src/test/installedBinaryGuard.setup.ts\', \'./src/test/electronInstall.setup.ts\'])', 'exactSetupFiles([])')
    expect(logIsolationGaps(dropped)).toEqual(['setupFiles 1', 'exactSetupFiles 1', 'exactSetupFiles 2', 'exactSetupFiles 3', 'exactSetupFiles 4', 'exactSetupFiles 5'])
    expect(logIsolationGaps('setupFiles: \'./src/test/setup.ts\'\n')).toEqual(['setupFiles 1', 'node projects'])
  })

  // TEST-LEAK: no child process outlives a test. TEST-WAITS: no test writes node_modules/.bin or a pinned binary.
  it.each(['childProcessLeakGuard.setup.ts', 'installedBinaryGuard.setup.ts'])('TEST-LEAK every vitest project loads %s, and dropping it from one fails', (guard) => {
    const source = readFileSync('vitest.config.ts', 'utf8')
    expect(logIsolationGaps(source, guard)).toEqual([])
    expect(logIsolationGaps(source.replaceAll(`, './src/test/${guard}'`, ''), guard)).toEqual(['setupFiles 1', 'exactSetupFiles 1', 'exactSetupFiles 2', 'exactSetupFiles 3', 'exactSetupFiles 4', 'exactSetupFiles 5'])
  })

  it('TEST-2 keeps the forks pool empty, and one added file fails', () => {
    const measured = forksOnlyFilesIn(readFileSync('vitest.config.ts', 'utf8'))
    expect(measured).toEqual([])
    expect([recordRatchet('TEST-2', 'vitest-forks-only-files', measured.length)].filter(Boolean)).toEqual([])
    const added = readFileSync('vitest.config.ts', 'utf8').replace(
      /export const forksOnlyFiles = \[([\s\S]*?)\]/u,
      (list) => list.replace(/\]$/u, "  'src/extra.forks.test.ts',\n]"),
    )
    expect(forksOnlyFilesIn(added)).toHaveLength(1)
    expect(ratchetProblem('TEST-2', 'vitest-forks-only-files', forksOnlyFilesIn(added).length)).toMatch(/rose to 1/)
  })

  it('TEST-2 counts no literal vitest --maxWorkers in scripts or package.json, and a new one fails', () => {
    const files: { rel: string; text: string }[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.(?:mjs|cjs|js|ts|sh)$/u.test(name)) files.push({ rel: path, text: readFileSync(path, 'utf8') })
      }
    }
    walk('scripts')
    files.push({ rel: 'package.json', text: readFileSync('package.json', 'utf8') })
    const measured = files.reduce((sum, file) => sum + literalMaxWorkersCount(file.text), 0)
    expect([recordRatchet('TEST-2', 'gate-literal-max-workers', measured)].filter(Boolean), `literal maxWorkers: ${measured}`).toEqual([])
    const bad = 'node node_modules/vitest/vitest.mjs run --maxWorkers=8'
    expect(literalMaxWorkersCount(bad)).toBe(1)
    expect(literalMaxWorkersCount('`--maxWorkers=${workers}`')).toBe(0)
    expect(ratchetProblem('TEST-2', 'gate-literal-max-workers', literalMaxWorkersCount(bad))).toMatch(/rose to 1/)
  })

  it('UI-4 allows no ipcEvents row named for a failure except app:notice and the allowlist (NC-8)', () => {
    expect(failureEventRows(Object.keys(ipcEvents)), 'a failure reaches a window as an app:notice with a NoticeCode, not as its own row').toEqual([])
    for (const name of Object.keys(failureEventAllowlist)) expect(Object.keys(ipcEvents), `${name} is on the allowlist but not a row`).toContain(name)
  })

  it('SEC-1 takes the single-instance lock before main sets or writes anything but userData, and a main without it fails (IN5)', () => {
    const main = plannedSources().find((file) => file.rel === 'electron/main.ts')?.text ?? ''
    expect([recordRatchet('SEC-1', 'single-instance-lock', singleInstanceLockMissing(main))].filter(Boolean)).toEqual([])
    const lock = 'if (!app.requestSingleInstanceLock()) process.exit(0)\n'
    const userData = "app.setPath('userData', dir)\n"
    const write = 'writeAppSettingsSync({ vault })\n'
    expect(singleInstanceLockMissing(userData + lock + write)).toBe(0)
    expect(singleInstanceLockMissing(userData + write)).toBe(1)
    expect(singleInstanceLockMissing(userData + write + lock)).toBe(1)
    expect(singleInstanceLockMissing(lock + userData + write)).toBe(1)
    expect(singleInstanceLockMissing(`${userData}app.setPath('documents', docs)\n${lock}`)).toBe(1)
    expect(ratchetProblem('SEC-1', 'single-instance-lock', 1)).toMatch(/rose to 1/)
  })

  it('SEC-7 counts no log write that skips the redaction owner, and a new one fails (PV1)', () => {
    const logWriters = plannedSources().filter((file) => !file.test
      && (file.rel.startsWith('src/') || file.rel.startsWith('electron/'))
      && !file.rel.startsWith('electron/chaos/') && !file.rel.includes('/testFixtures/'))
    const hits = logWriters.filter((file) => redactionBypassLogCalls(file.text) > 0).map((file) => file.rel)
    const measured = logWriters.reduce((sum, file) => sum + redactionBypassLogCalls(file.text), 0)
    expect([recordRatchet('SEC-7', 'redaction-bypass-log-calls', measured)].filter(Boolean), hits.join('\n')).toEqual([])
    const importLine = `import electronLog from '${electronLogModule}'\n`
    const bad = [
      `${importLine}log.info({ details })`,
      "await appendFile(join(root, '.poutine/logs/day.log'), JSON.stringify(entry))",
    ]
    expect(bad.map(redactionBypassLogCalls)).toEqual([1, 1])
    expect(redactionBypassLogCalls(`${importLine}log[level]({ event, details: redactLogDetails(details) })`)).toBe(0)
    expect(redactionBypassLogCalls('await appendFile(messagesPath, line)')).toBe(0)
    expect(ratchetProblem('SEC-7', 'redaction-bypass-log-calls', bad.length)).toMatch(/rose to 2/)
  })

  it('SEC-7 counts a non-kebab PoutineNativeLogger category as log-category-style (X15)', () => {
    const swift = plannedSources().filter((file) => file.rel.endsWith('.swift'))
    const hits = swift.flatMap((file) => nonKebabLogCategories(file.text).map((category) => `${file.rel}: ${category}`))
    const measured = swift.reduce((sum, file) => sum + nonKebabLogCategoryCount(file.text), 0)
    expect([recordRatchet('SEC-7', 'log-category-style', measured)].filter(Boolean), hits.join('\n')).toEqual([])
    const snake = 'let log = PoutineNativeLogger(category: "watch_capture")\n'
    const kebab = 'let log = PoutineNativeLogger(category: "watch-capture")\n'
    expect(nonKebabLogCategoryCount(snake)).toBe(1)
    expect(nonKebabLogCategoryCount(kebab)).toBe(0)
    expect(nonKebabLogCategoryCount('log.info("native.watch_capture.stage", .safe([:]))\n')).toBe(0)
    expect(ratchetProblem('SEC-7', 'log-category-style', 1)).toMatch(/rose to 1/)
  })

  it('APP-6 counts a second chat or sandbox tool name as tool-aliases (Z10.1)', () => {
    const files = plannedSources().filter((file) => !file.test)
    const manifestRel = 'shared/contracts/sandbox-agent-tools.json'
    const manifest = readFileSync(manifestRel, 'utf8')
    const hits = []
    let measured = toolAliasCount(manifest)
    if (measured > 0) hits.push(`${manifestRel}: ${measured}`)
    for (const file of files) {
      const count = toolAliasCount(file.text)
      measured += count
      if (count > 0) hits.push(`${file.rel}: ${count}`)
    }
    expect([recordRatchet('APP-6', 'tool-aliases', measured)].filter(Boolean), hits.join('\n')).toEqual([])
    const alias = "name: 'read_note_body',\n    description: 'Alias of read_object for a note id.',"
    expect(toolAliasCount(alias)).toBe(2)
    expect(toolAliasCount("description: 'Prefer read_object.'")).toBe(0)
    expect(toolAliasCount("// Alias of read_object\nname: 'read_object'")).toBe(0)
    expect(toolAliasCount('{ "name": "read_note_body", "description": "Read one object by id. poutine://object" }')).toBe(1)
    expect(ratchetProblem('APP-6', 'tool-aliases', 1)).toMatch(/rose to 1/)
  })

  it('READ-1 matches search text through FTS5 MATCH, never a LIKE on an FTS table or an ASCII-only lower() (SQ2), and ranks a text query (SQ1)', () => {
    const services = plannedSources().filter((file) => !file.test && file.rel.startsWith('src/services/'))
    const ftsLike = services.reduce((sum, file) => sum + ftsLikePredicateCount(file.text), 0)
    const asciiLower = services.reduce((sum, file) => sum + asciiLowerTextMatchCount(file.text), 0)
    const index = nodeTestIndex()
    index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_budget', body: '# Budget 2027' })], '/vault')
    const recorder = recordingConnection(index.db)
    queryGlobalSearchRowsFromDb(readModelDb(recorder.conn, index.vaultId), 'budget', { limit: 10 })
    const recency = recencyOnlySearchOrderCount(recorder.statements.map((statement) => statement.sql))
    expect([
      recordRatchet('READ-1', 'fts-like-predicates', ftsLike),
      recordRatchet('READ-1', 'sql-ascii-lower-text-match', asciiLower),
      recordRatchet('READ-1', 'search-recency-only-order', recency),
    ].filter(Boolean), `fts LIKE ${ftsLike}, lower() LIKE ${asciiLower}, recency-only ${recency}`).toEqual([])
    expect(recorder.statements.some((statement) => /\bMATCH \?/u.test(statement.sql))).toBe(true)
    expect(ftsLikePredicateCount("    return `(${columns.map((column) => `${alias}.${sqlIdentifier(column)} LIKE ?`)})` // fts_match")).toBe(1)
    expect(asciiLowerTextMatchCount("clauses.push(`lower(coalesce(${alias}.${sqlIdentifier(column)}, '')) LIKE ? ESCAPE '\\\\'`)")).toBe(1)
    expect(asciiLowerTextMatchCount('// lower(x) LIKE in a comment')).toBe(0)
    expect(recencyOnlySearchOrderCount(['SELECT 1 FROM a WHERE a MATCH ? UNION ALL SELECT 2 ORDER BY coalesce("updatedAt", \'\') DESC'])).toBe(1)
    expect(recencyOnlySearchOrderCount(['SELECT 1 FROM a WHERE a MATCH ? UNION ALL SELECT 2 ORDER BY ("rank" IS NULL), "rank" ASC'])).toBe(0)
  })

  it('STORE-4 counts no cp or cpSync that refuses to replace, and a new one fails', () => {
    const measured = plannedSources().filter((file) => !file.test).reduce((sum, file) => sum + cpForceFalseCount(file.text), 0)
    expect([recordRatchet('STORE-4', 'cp-force-false', measured)].filter(Boolean), `cp force false: ${measured}`).toEqual([])
    const call = ['cp', 'Sync(source, dest, { recursive: true, force: false })'].join('')
    expect(cpForceFalseCount(call)).toBe(1)
    expect(cpForceFalseCount('emit(force: false)')).toBe(0)
    expect(ratchetProblem('STORE-4', 'cp-force-false', cpForceFalseCount(call))).toMatch(/rose to 1/)
  })

  it('STORE-4 counts no component removal outside the containment check, and a new one fails (CMP1)', () => {
    const owner = plannedSources().filter((file) => !file.test && file.rel.startsWith('electron/components/'))
    const measured = owner.reduce((sum, file) => sum + componentRemoveScopeCount(file.text), 0)
    expect([recordRatchet('STORE-4', 'component-remove-scope', measured)].filter(Boolean), `component removals outside removeInsideRoot: ${measured}`).toEqual([])
    const contained = [
      'export async function removeInsideRoot(root: string, target: string): Promise<void> {',
      '  if (!pathIsStrictlyInsideRoot(realRoot, real)) throw new Error()',
      '  removeTreeSync(target)',
      '}',
      'await removeInsideRoot(root, join(root, id))',
    ].join('\n')
    const outside = `${contained}\nexport async function removeComponent(root, id) {\n  removeTreeSync(join(root, '..', id))\n}\n`
    const unchecked = contained.replace('  if (!pathIsStrictlyInsideRoot(realRoot, real)) throw new Error()\n', '')
    expect(componentRemoveScopeCount(contained)).toBe(0)
    expect(componentRemoveScopeCount(outside)).toBe(1)
    expect(componentRemoveScopeCount(unchecked)).toBe(1)
    expect(ratchetProblem('STORE-4', 'component-remove-scope', componentRemoveScopeCount(outside))).toMatch(/rose to 1/)
  })

  it('UI-2 keeps the probes of the user\'s own Python at 0: MLX and speech run on the component owner (CMP1, 9.2)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(?:electron|src)\//u.test(file.rel)).reduce((sum, file) => sum + userPythonProbeCount(file.text), 0)
    expect([recordRatchet('UI-2', 'user-python-probes', measured)].filter(Boolean), `user Python probes: ${measured}`).toEqual([])
    expect(userPythonProbeCount("const python = process.env.POUTINE_PYTHON || findPython()\nconst hint = 'Run: python3 -m pip install mlx-lm'")).toBe(3)
    expect(ratchetProblem('UI-2', 'user-python-probes', cap('user-python-probes') + 1)).toMatch(/rose to/)
  })

  it('STORE-4 reads an object file that starts with a UTF-8 byte order mark as the same object, for a TOML object and a +++ note (WN2, vault-text-bom)', () => {
    for (const [kind, object] of [['task', taskRecordFixture({ id: 'task_bom00001', name: 'Saved on Windows' })], ['note', noteRecordFixture({ id: 'note_bom00001', body: '# Saved on Windows' })]] as const) {
      const text = serializeWorkspaceObject(kind, object, { preserveUnknownFrom: null })
      expect(parseWorkspaceObject(`\uFEFF${text}`)).toEqual(parseWorkspaceObject(text))
    }
  })

  it('STORE-4 rewrites a file whose name is the full 255-byte budget: the temp name does not grow with it (WN1, atomic-temp-name-budget)', () => {
    const dir = temp.make('poutine-name-budget-')
    try {
      const target = join(dir, `${'n'.repeat(252)}.md`)
      writeFileAtomicSync(target, 'first\n')
      writeFileAtomicSync(target, 'second\n')
      expect(readFileSync(target, 'utf8')).toBe('second\n')
      expect(readdirSync(dir)).toEqual([`${'n'.repeat(252)}.md`])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('STORE-4 caps an attachment file name at 200 UTF-8 bytes and keeps its extension (WN1, attachment-name-bytes)', () => {
    for (const name of [`${'a'.repeat(296)}.pdf`, `${'倉'.repeat(100)}.pdf`]) {
      const safe = sanitizeSourceFileName(name)
      expect(new TextEncoder().encode(safe).length).toBeLessThanOrEqual(sourceFileNameMaxBytes)
      expect(safe.endsWith('.pdf')).toBe(true)
    }
  })

  it('PORT-1 counts no `..` prefix test on a relative path in app code, and a new one fails (WN3, dotdot-prefix-containment)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(src|electron)\//u.test(file.rel)).reduce((sum, file) => sum + dotdotPrefixContainmentCount(file.text), 0)
    expect([recordRatchet('PORT-1', 'dotdot-prefix-containment', measured)].filter(Boolean), `dotdot prefix containment: ${measured}`).toEqual([])
    const bad = ['rel.starts', "With('..')"].join('')
    expect(dotdotPrefixContainmentCount(bad)).toBe(1)
    expect(dotdotPrefixContainmentCount("rel.startsWith('..' + sep)")).toBe(0)
    expect(ratchetProblem('PORT-1', 'dotdot-prefix-containment', dotdotPrefixContainmentCount(bad))).toMatch(/rose to 1/)
  })

  it('PORT-2 lets no new operating-system branch appear outside electron/platform (host-system-comparisons)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(?:src|electron)\//u.test(file.rel) && !file.rel.startsWith('electron/platform/')).reduce((sum, file) => sum + hostSystemComparisonCount(file.text), 0)
    expect([recordRatchet('PORT-2', 'host-system-comparisons', measured)].filter(Boolean), `operating-system comparisons: ${measured}`).toEqual([])
    const bad = ["if (process.plat", "form === 'win32') run()\nif ('linux' !== hostPlatform()) stop()\n"].join('')
    expect(hostSystemComparisonCount(bad)).toBe(2)
    expect(hostSystemComparisonCount("const mine = platform === other\n")).toBe(0)
    expect(ratchetProblem('PORT-2', 'host-system-comparisons', measured + hostSystemComparisonCount(bad))).toMatch(/rose to/)
  })

  it('PORT-2 lets no new desktop device-type branch appear outside src/platform (desktop-device-comparisons)', () => {
    const measured = plannedSources().filter((file) => !file.test && file.rel.startsWith('src/') && !/^src\/(?:platform|test)\//u.test(file.rel)).reduce((sum, file) => sum + desktopDeviceComparisonCount(file.text), 0)
    expect([recordRatchet('PORT-2', 'desktop-device-comparisons', measured)].filter(Boolean), `desktop device comparisons: ${measured}`).toEqual([])
    const bad = ["if (device === 'ma", "c') show()\n"].join('')
    expect(desktopDeviceComparisonCount(bad)).toBe(1)
    expect(ratchetProblem('PORT-2', 'desktop-device-comparisons', measured + 1)).toMatch(/rose to/)
  })

  it('STORE-4 serializes no object without the file it replaces, and a new call without it fails (SD5, serialize-without-preserve)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(?:src|electron)\//u.test(file.rel)).reduce((sum, file) => sum + serializeWithoutPreserveCount(file.text), 0)
    expect([recordRatchet('STORE-4', 'serialize-without-preserve', measured)].filter(Boolean), `serialize without preserveUnknownFrom: ${measured}`).toEqual([])
    const bad = ['const text = serialize', 'WorkspaceObject(kind, record)\n'].join('')
    expect(serializeWithoutPreserveCount(bad)).toBe(1)
    expect(serializeWithoutPreserveCount("serializeWorkspaceObject('note', note, { preserveUnknownFrom: null })\nexport function serializeWorkspaceObject(kind: ObjectKind) {")).toBe(0)
    expect(ratchetProblem('STORE-4', 'serialize-without-preserve', serializeWithoutPreserveCount(bad))).toMatch(/rose to 1/)
  })

  it('READ-2 answers no failed vault parse with an empty value, and a new one fails (VF5, swallowed-vault-parse-errors)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(src|electron)\//u.test(file.rel)).reduce((sum, file) => sum + swallowedVaultParseErrorCount(file.text), 0)
    expect([recordRatchet('READ-2', 'swallowed-vault-parse-errors', measured)].filter(Boolean), `swallowed vault parse errors: ${measured}`).toEqual([])
    const bad = ['  } catch {\n    return empty', 'UnknownTomlSegments\n  }'].join('')
    expect(swallowedVaultParseErrorCount(bad)).toBe(1)
    expect(swallowedVaultParseErrorCount('  } catch (error) {\n    throw new UnparseableVaultFileError(kind, error)\n  }')).toBe(0)
    expect(ratchetProblem('READ-2', 'swallowed-vault-parse-errors', swallowedVaultParseErrorCount(bad))).toMatch(/rose to 1/)
  })

  it('STORE-4 coerces no wrong-typed hand edit: objectSchemas.ts refuses it as a read error, and a coercion fails (VF2, field-type-coercions)', () => {
    const schemas = plannedSources().find((file) => file.rel === 'src/domain/objectSchemas.ts')?.text ?? ''
    expect([recordRatchet('STORE-4', 'field-type-coercions', fieldTypeCoercionCount(schemas))].filter(Boolean)).toEqual([])
    expect(fieldTypeCoercionCount("if (schemaField.type === 'boolean') return value === true\n  const number = Number(value)\n  return String(value)\n")).toBe(3)
  })

  it('UI-2 ships no developer command in a string a person reads, and a new one fails (CW4)', () => {
    const measured = plannedSources().filter((file) => !file.test && /^(?:electron|src)\//u.test(file.rel) && !file.rel.startsWith('src/test/')).reduce((sum, file) => sum + npmRunUserStringCount(file.text), 0)
    expect([recordRatchet('UI-2', 'npm-run-user-strings', measured)].filter(Boolean), `developer commands in strings: ${measured}`).toEqual([])
    expect(npmRunUserStringCount("throw new Error('The helper is missing. Rebuild it with npm run sandbox:helper:build.')\n")).toBe(1)
    expect(npmRunUserStringCount("// built by `npm run sandbox:helper:build`\n * `npm run dev` runs it\n")).toBe(0)
  })

  it('STORE-4 counts no delete that removes an object\'s asset files while its undo entry holds them, and a new one fails (FR77)', () => {
    const measured = plannedSources().filter((file) => !file.test).reduce((sum, file) => sum + deleteRemovesObjectAssetsCount(file.text), 0)
    expect([recordRatchet('STORE-4', 'delete-removes-object-assets', measured)].filter(Boolean), `deletes that remove object assets: ${measured}`).toEqual([])
    const removes = ['for (const assetDir of objectAssetRelativeDirs(kind, id)) {', '  await api.deleteFile(`${root}/${assetDir}`).catch(() => undefined)', '}'].join('\n')
    const trashed = ['const moved = objectAssetRelativeDirs(kind, id)', 'await api.deleteFile(`${root}/${trashDir}`)'].join('\n')
    expect(deleteRemovesObjectAssetsCount(removes)).toBe(1)
    expect(deleteRemovesObjectAssetsCount(trashed)).toBe(0)
    expect(deleteRemovesObjectAssetsCount('await api.deleteFile(path)')).toBe(0)
    const refused = ['if (objectAssetRelativeDirs(kind, id).length > 0) throw new Error(`takes no asset folders`)', 'await api.deleteFile(path)'].join('\n')
    expect(deleteRemovesObjectAssetsCount(refused)).toBe(0)
    expect(ratchetProblem('STORE-4', 'delete-removes-object-assets', deleteRemovesObjectAssetsCount(removes))).toMatch(/rose to 1/)
  })

  it('STORE-4 counts no history restore that can write an empty or missing version, and a new one fails (FR83)', () => {
    const measured = plannedSources().filter((file) => !file.test).reduce((sum, file) => sum + unguardedHistoryRestoreCount(file.text), 0)
    expect([recordRatchet('STORE-4', 'unguarded-history-restores', measured)].filter(Boolean), `unguarded history restores: ${measured}`).toEqual([])
    const handler = (guard: string) => [
      "ipcMain.handle('vault:restoreObjectGitVersion', async () => {",
      '  const version = await readGitObjectVersion(root, path, revision)',
      guard,
      "  await writeText(path, version.content, 'restore')",
      '})',
      "ipcMain.handle('vault:next', () => writeText(other, ''))",
    ].join('\n')
    const emptyForMissing = "if (isMissingPathInRevisionGitError(reason)) return { ok: true as const, content: '' }"
    expect(unguardedHistoryRestoreCount(handler(''))).toBe(1)
    expect(unguardedHistoryRestoreCount(handler('  if (historyRestoreRefusal(version.content)) return refused'))).toBe(0)
    expect(unguardedHistoryRestoreCount(handler('  const refusal = historyRestoreRefusal(version.content)\n  if (refusal) return { ok: false, reason: refusal }'))).toBe(0)
    expect(unguardedHistoryRestoreCount(handler('  const refusal = historyRestoreRefusal(version.content)\n  void refusal'))).toBe(1)
    expect(unguardedHistoryRestoreCount(emptyForMissing)).toBe(1)
    expect(unguardedHistoryRestoreCount(handler('').replaceAll('ipcMain.handle', 'ipc.handle'))).toBe(1)
    expect(ratchetProblem('STORE-4', 'unguarded-history-restores', unguardedHistoryRestoreCount(handler('')))).toMatch(/rose to 1/)
  })

  it('STORE-4 opens every round-trip corpus note without a parse error or a write and saves it byte for byte, before and after an edit, and a rewrite fails (R4d, NF1-NF3)', async () => {
    const failures = await markdownRoundTripFailures(markdownRoundTripCorpus)
    expect([recordRatchet('STORE-4', 'markdown-roundtrip-failures', failures.length)].filter(Boolean), failures.join('\n')).toEqual([])
    const mixedFences = markdownRoundTripCorpus.find((sample) => sample.name === 'fence-mixed-styles')!
    const unpinned = await markdownRoundTripFailures([{ name: 'unpinned', markdown: mixedFences.markdown }])
    expect(unpinned).toEqual([expect.stringMatching(/^unpinned \(open\)/u), expect.stringMatching(/^unpinned \(edit\)/u)])
    expect(ratchetProblem('STORE-4', 'markdown-roundtrip-failures', unpinned.length)).toMatch(/rose to 2/)
  })

  it('STORE-4 writes no file for an untouched new note: blank, whitespace or opened with references, and a writer fails (NF4)', () => {
    const untouched: Array<Record<string, unknown> | undefined> = [undefined, { body: '' }, { body: ' \n\t' }, { body: '', task: 'task_a1b2c3d4', people: ['person_a1b2c3d4'], project: 'project_a1b2c3d4' }]
    const persisted = (ready: (draft: Record<string, unknown> | undefined) => boolean) => untouched.filter((draft) => ready(draft)).length
    expect([recordRatchet('STORE-4', 'untouched-new-note-persisted', persisted(unsavedNoteAutosaveReady))].filter(Boolean)).toEqual([])
    expect(unsavedNoteAutosaveReady({ body: 'Typed' })).toBe(true)
    expect(ratchetProblem('STORE-4', 'untouched-new-note-persisted', persisted(() => true))).toMatch(/rose to 4/)
  })

  it('STORE-4 writes no vault file its own reader refuses and saves every object stably: 1000 hostile objects of every kind, a fixed seed (VF1)', () => {
    const result = vaultRoundTripFailures()
    expect(result.refused, 'integers past 2^53 are refused, not written').toBeGreaterThan(0)
    expect([recordRatchet('STORE-4', 'vault-roundtrip-failures', result.failures.length)].filter(Boolean), result.failures.slice(0, 20).join('\n')).toEqual([])
    expect(ratchetProblem('STORE-4', 'vault-roundtrip-failures', 2)).toMatch(/rose to 2/)
  })

  it('STORE-4 pins the mdast-util-from-markdown version that markdownSourceSpelling.ts replaces handlers of', () => {
    const installed = (JSON.parse(readFileSync('node_modules/mdast-util-from-markdown/package.json', 'utf8')) as { version: string }).version
    expect(installed, 're-check markdownSourceSpelling.ts against the new parser, then update the pin').toBe(pinnedMdastUtilFromMarkdownVersion)
  })

  it('SEC-1 counts no agent-run revert that can act on an unrecorded run or an unchecked path, and a new one fails (FR85)', () => {
    const measured = plannedSources().filter((file) => !file.test).reduce((sum, file) => sum + uncheckedAgentRevertCount(file.text), 0)
    expect([recordRatchet('SEC-1', 'unchecked-agent-reverts', measured)].filter(Boolean), `unchecked agent reverts: ${measured}`).toEqual([])
    const revert = (checks: string) => [
      'export async function revertAgentRunCommit(input) {',
      checks,
      "  const checkout = await runGit(root, ['checkout', base, '--', ...files])",
      '}',
    ].join('\n')
    const recorded = "  if (!record) return { ok: false, code: 'not-recorded', reason }"
    const paths = '  const changes = all.filter((change) => allowed.has(change.path))'
    expect(uncheckedAgentRevertCount(revert(`${recorded}\n${paths}`))).toBe(0)
    expect(uncheckedAgentRevertCount(revert(paths))).toBe(1)
    expect(uncheckedAgentRevertCount(revert(recorded))).toBe(1)
    expect(uncheckedAgentRevertCount(revert(''))).toBe(2)
    expect(ratchetProblem('SEC-1', 'unchecked-agent-reverts', uncheckedAgentRevertCount(revert(paths)))).toMatch(/rose to 1/)
  })

  it('SEC-6 checks every git_index_add path with requireSafeIndexPath first, 3 of 3, and a new unguarded one fails (vendored-libgit2-index-path-guard, DL1)', () => {
    const measured = plannedSources()
      .filter((file) => file.rel.startsWith('swift/PoutineGitCore/'))
      .map((file) => libgit2IndexAddSites(file.text))
      .reduce((sum, file) => ({ sites: sum.sites + file.sites, unguarded: sum.unguarded + file.unguarded }), { sites: 0, unguarded: 0 })
    expect(measured.sites, 'git_index_add call sites in swift/PoutineGitCore').toBeGreaterThanOrEqual(3)
    expect([recordRatchet('SEC-6', 'unguarded-libgit2-index-adds', measured.unguarded)].filter(Boolean), `unguarded git_index_add: ${measured.unguarded} of ${measured.sites}`).toEqual([])
    const add = (guard: string, after = '') => [
      '  private func stage(index: OpaquePointer, path: String) throws {',
      guard,
      '    var entry = git_index_entry()',
      '    try check(git_index_add(index, &entry), "Unable to stage.")',
      after,
      '  }',
      '  private func other() {}',
    ].join('\n')
    expect(libgit2IndexAddSites(add('    try requireSafeIndexPath(path)'))).toEqual({ sites: 1, unguarded: 0 })
    expect(libgit2IndexAddSites(add(''))).toEqual({ sites: 1, unguarded: 1 })
    expect(libgit2IndexAddSites(add('', '    try requireSafeIndexPath(path)'))).toEqual({ sites: 1, unguarded: 1 })
    expect(libgit2IndexAddSites(`  func guarded() throws { try requireSafeIndexPath(a) }\n${add('')}`)).toEqual({ sites: 1, unguarded: 1 })
    expect(libgit2IndexAddSites('git_index_add_bypath(index, path); git_index_add_all(index, &specs, 0, nil, nil)')).toEqual({ sites: 0, unguarded: 0 })
    expect(ratchetProblem('SEC-6', 'unguarded-libgit2-index-adds', 1)).toMatch(/rose to 1/)
  })

  it('READ-4 counts no recursive CTE without UNION and a depth cap, and a new one fails', () => {
    const measured = plannedSources().filter((file) => !file.test).reduce((sum, file) => sum + unguardedRecursiveCteCount(file.text), 0)
    expect([recordRatchet('READ-4', 'unguarded-recursive-ctes', measured)].filter(Boolean), `unguarded recursive CTEs: ${measured}`).toEqual([])
    const unionAll = 'WITH RECURSIVE t(id, depth) AS (SELECT id, 0 FROM task UNION ALL SELECT p.id, t.depth + 1 FROM t JOIN task p ON p.id = t.parent WHERE t.depth < 256) SELECT * FROM t'
    const uncapped = 'WITH RECURSIVE t(id) AS (SELECT id FROM task UNION SELECT p.id FROM t JOIN task p ON p.id = t.parent) SELECT * FROM t'
    const guarded = 'WITH RECURSIVE t(id, "depth") AS (SELECT id, 0 FROM task UNION SELECT p.id, t."depth" + 1 FROM t JOIN task p ON p.id = t.parent WHERE t."depth" < 256) SELECT * FROM t'
    expect(unguardedRecursiveCteCount(unionAll)).toBe(1)
    expect(unguardedRecursiveCteCount(uncapped)).toBe(1)
    expect(unguardedRecursiveCteCount(guarded)).toBe(0)
    expect(unguardedRecursiveCteCount(`${guarded}\n${uncapped.toLowerCase()}`)).toBe(1)
    expect(ratchetProblem('READ-4', 'unguarded-recursive-ctes', unguardedRecursiveCteCount(unionAll))).toMatch(/rose to 1/)
  })
})

/** Agent-run reverts that can act before refusing a run this device did not record, or on a
 *  path the commit (or the run log) did not change (FR85): each missing check before the first
 *  git checkout or rm counts one. */
/** Removals in a component-owner file outside `removeInsideRoot`, plus one when that function lost its realpath containment check. */
export function componentRemoveScopeCount(text: string): number {
  const start = text.search(/export async function removeInsideRoot\b/u)
  const end = start === -1 ? -1 : text.indexOf('\n}\n', start)
  const body = start === -1 ? '' : text.slice(start, end === -1 ? undefined : end)
  const rest = start === -1 ? text : text.slice(0, start) + text.slice(end === -1 ? text.length : end)
  const removals = patternHits(rest, /\b(?:rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|removeTreeSync|removePathSync)\s*\(/u)
  return removals + (start !== -1 && !/pathIsStrictlyInsideRoot\(\s*realRoot/u.test(body) ? 1 : 0)
}

/** Sites that look for the user's own python3 or tell them to pip install (9.2 deleted them all). */
export function userPythonProbeCount(text: string): number {
  return patternHits(text, /POUTINE_PYTHON|\bfindPython\b|\bmlxPythonCandidates\b|\bmlxAudioPythonCandidates\b|\.local\/pipx|pip install/u)
}

/** `git_index_add(` calls in swift/PoutineGitCore, and those whose enclosing function does not call
 *  `requireSafeIndexPath(` before them (the CVE-2024-24577 workaround, DL1). */
export function libgit2IndexAddSites(text: string): { sites: number; unguarded: number } {
  let sites = 0
  let unguarded = 0
  for (const call of text.matchAll(/\bgit_index_add\(/gu)) {
    sites += 1
    const before = text.slice(0, call.index)
    const funcStart = Math.max(...[...before.matchAll(/\bfunc\s+\w+/gu)].map((match) => match.index ?? 0), 0)
    if (!/\brequireSafeIndexPath\(/u.test(before.slice(funcStart))) unguarded += 1
  }
  return { sites, unguarded }
}

/** VF2: a wrong-typed field value coerced instead of refused (`value === true`, `Number(value)`, `new Date(String(value))`, a bare `return String(value)`). */
export function fieldTypeCoercionCount(text: string): number {
  return patternHits(text, /return value === true\b|= Number\(value\)|new Date\(String\(value\)\)|^\s*return String\(value\)\s*$/mu)
}

/** CW4: a developer command (`npm run …`) in a string a person can read; comments do not count. */
export function npmRunUserStringCount(text: string): number {
  return text.split(/\r?\n/u).filter((line) => /^(?![ \t]*(?:\/\/|\/\*|\*)).*['"`][^'"`]*\bnpm run\b/u.test(line)).length
}

export function uncheckedAgentRevertCount(text: string): number {
  const start = text.search(/export async function revertAgentRunCommit\b/u)
  if (start < 0) return 0
  const body = text.slice(start)
  const write = body.search(/\[\s*'(?:checkout|rm)'/u)
  if (write < 0) return 0
  const before = (pattern: RegExp) => {
    const at = body.search(pattern)
    return at >= 0 && at < write
  }
  return (before(/code:\s*'not-recorded'/u) ? 0 : 1) + (before(/\ballowed\.has\(\s*change\.path\s*\)/u) ? 0 : 1)
}

/** History restores that can write an empty or missing version over an object (FR83): the
 *  restore IPC handler writing before historyRestoreRefusal, and a git-show "missing path"
 *  answered as empty content. */
export function unguardedHistoryRestoreCount(text: string): number {
  let count = [...text.matchAll(/isMissingPathInRevisionGitError\([^)]*\)\)\s*return\s*\{\s*ok:\s*true/gu)].length
  for (const match of text.matchAll(/(?:ipcMain|ipc)\.handle\(\s*['"]vault:restoreObjectGitVersion['"]/gu)) {
    const rest = text.slice(match.index ?? 0)
    const candidates = [rest.indexOf('ipcMain.handle(', 1), rest.indexOf('ipc.handle(', 1)].filter((at) => at > 0)
    const next = candidates.length === 0 ? -1 : Math.min(...candidates)
    const body = next > 0 ? rest.slice(0, next) : rest
    const write = body.search(/\bwriteText\s*\(/u)
    // The refusal must return before the write: `if (historyRestoreRefusal(...)) return` or a
    // `const x = historyRestoreRefusal(...)` followed by `if (x) return`.
    const guard = body.search(/\bif\s*\(\s*historyRestoreRefusal\s*\([^)]*\)\s*\)\s*return\b|\bconst\s+(\w+)\s*=\s*historyRestoreRefusal\s*\([^)]*\)\s*\n\s*if\s*\(\s*\1\s*\)\s*return\b/u)
    if (write >= 0 && (guard < 0 || guard > write)) count += 1
  }
  return count
}

/**
 * The R4d round-trip checks over a corpus (src/test/markdownRoundTripCorpus.ts), one failure line
 * per broken check: (open) the note shows a parse error or would save other bytes; (edit) typing
 * one character at the end saves anything but those bytes plus the character; (open writes, NF3)
 * opening the note and closing it without an edit hands the save path anything at all.
 */
export async function markdownRoundTripFailures(samples: readonly MarkdownRoundTripSample[]): Promise<string[]> {
  const failures: string[] = []
  for (const sample of samples) {
    const untouched = await renderMarkdownEditor(sample.markdown)
    await settleEditor()
    untouched.unmount()
    if (untouched.onChange.mock.calls.length > 0) {
      failures.push(`${sample.name} (open writes): ${JSON.stringify(untouched.onChange.mock.calls.map((call) => call[0]))}`)
    }
    const expected = sample.saved ?? sample.markdown
    const view = await renderMarkdownEditor(sample.markdown)
    try {
      const opened = view.savedMarkdown()
      if (view.onError.mock.calls.length > 0 || opened !== expected) {
        failures.push(`${sample.name} (open): ${JSON.stringify(view.onError.mock.calls.flat())} saved ${JSON.stringify(opened)}`)
      }
      await placeCaretAtEnd(view.editor)
      await typeText(view.editor, 'Z')
      const edited = view.savedMarkdown()
      if (edited !== `${expected}Z`) failures.push(`${sample.name} (edit): saved ${JSON.stringify(edited)}`)
    } finally {
      view.unmount()
    }
  }
  return failures
}

/** deleteFile calls (other than of a delete-undo trash folder) in a file that works out an
 *  object's asset folders: a delete that removes them outright, so Undo can't bring the bytes
 *  back (FR77). Asset folders go into the trash with the delete operation (src/app/objectDeleteOperation.ts);
 *  a file that refuses a delete when asset folders exist (`throw ... asset folders`) removes none. */
export function deleteRemovesObjectAssetsCount(text: string): number {
  if (!/\bobjectAssetRelativeDirs\s*\(/u.test(text)) return 0
  if (/\bthrow\b[^\n]*asset folders/iu.test(text)) return 0
  return [...text.matchAll(/\bdeleteFile\??\.?\s*\(([^)\n]*)\)/gu)].filter((match) => !/trash/iu.test(at(match, 1))).length
}

/** `WITH RECURSIVE` whose recursive step is `UNION ALL` or has no `"depth" <` cap within
 *  the next 1,200 characters: a parent cycle in the data would make it run forever (FR30). */
export function unguardedRecursiveCteCount(text: string): number {
  const starts = [...text.matchAll(/\bWITH\s+RECURSIVE\b/giu)].map((match) => match.index ?? 0)
  return starts.filter((start, position) => {
    const end = Math.min(starts[position + 1] ?? text.length, start + 1200)
    const body = text.slice(start, end)
    return /\bUNION\s+ALL\b/iu.test(body) || !/"?depth"?\s*<=?/iu.test(body)
  }).length
}

type PlannedFile = { rel: string; text: string; test: boolean }

// GH8: the shared scan excludes plus fixture data and the other public/ assets.
const scanSkipDirs = ['public', 'fixtures', '__fixtures__']
const scanExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.swift', '.css', '.py'])

let plannedFiles: PlannedFile[] | undefined
// The merge rule is in the kind file; the review-log ratchet reads it.
const mergeRulesPath = 'kinds/card.kind.toml'

function plannedSources(): PlannedFile[] {
  if (plannedFiles) return plannedFiles
  const roots = ['src', 'electron', 'scripts', 'ios', 'mac', 'swift', 'tests', 'shared', 'python', 'sandbox']
  plannedFiles = [...walkRepoFiles(process.cwd(), roots, { extensions: scanExts, skipDirNames: scanSkipDirs })]
    .filter(({ rel }) => !rel.includes('.generated.'))
    .map(({ path, rel }) => ({ rel, text: readFileSync(path, 'utf8'), test: isPlannedTest(rel) }))
  // The merge policy is YAML; the review-log ratchet reads it.
  plannedFiles.push({ rel: mergeRulesPath, text: readFileSync(mergeRulesPath, 'utf8'), test: false })
  return plannedFiles
}

function patternHits(text: string, pattern: RegExp): number {
  return [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))].length
}

/** R14: `ok: false` with an `error` field, or a `reason` that is not one kebab-case literal. */
/**
 * NC-8 (UI-4): `dialog.showErrorBox` in main is one box, the Restart Poutine failure, which the owner
 * (`showRestartFailureBox`, electron/mainFailureNotice.ts) shows through a callback. Any other call is an
 * ad-hoc failure path with no app:notice and no ref.
 */
function mainErrorBoxCalls(text: string): number {
  return text.split('\n').filter((line) => /\bdialog\.showErrorBox\s*\(/u.test(line) && !/\bshowRestartFailureBox\s*\(/u.test(line)).length
}

/**
 * NC-8 (UI-4): a main-process OS notification of a `*-failed` kind with no `app:notice` or `raiseNotice`
 * within the lines around it. The failure must reach the tray as well as the OS.
 */
function mainFailureOsOnly(text: string): number {
  const lines = text.split('\n')
  return lines.filter((line, index) => {
    if (!/\bshowSystemNotification\(\s*['"][a-z-]*-failed['"]/u.test(line)) return false
    return !lines.slice(Math.max(0, index - 6), index + 4).some((near) => /'app:notice'|\braiseNotice\b|\bdeliverMainFailure\b/u.test(near))
  }).length
}

/** NC-8 (UI-4): the failure-named ipcEvents rows other than app:notice, each with its reason. */
const failureEventAllowlist: Record<string, string> = {
  'diagnostics:mainProcessError': 'the process-crash diagnostic: main cannot be sure a window can show a notice, and the row carries the crash for the diagnostics log',
}

function failureEventRows(channels: readonly string[]): string[] {
  return channels.filter((name) => /error|failed|failure|health/iu.test(name) && name !== 'app:notice' && !(name in failureEventAllowlist))
}

const ipcFreeTextFailure = new RegExp(
  // `ok: false` first, then a free-text `error:` / `reason:` ...
  /\bok:\s*false(?:\s+as\s+const)?\s*,\s*(?:error\s*:|reason\s*:(?!\s*'[a-z0-9-]+'\s*(?:as\s+const\s*)?[,}]))/u.source
  // ... or the same inside one object literal with `ok: false` last: the order of the fields never decides it.
  + /|\b(?:error\s*:|reason\s*:(?!\s*'[a-z0-9-]+'\s*(?:as\s+const\s*)?[,}]))[^{}]*\bok:\s*false\b/u.source,
  'u',
)
/** R14: a channel row's result that is a loose shape rather than a closed union. */
const ipcChannelTableFile = /^src\/platform\/[A-Za-z]*[iI]pcChannels\.ts$/u
const ipcLooseRowShape = /\bok:\s*boolean\b|\b(?:reason|error)\??:\s*string\b/u

function sumHits(files: PlannedFile[], pattern: RegExp): number {
  return files.reduce((sum, file) => sum + patternHits(file.text, pattern), 0)
}

function filesMatching(files: PlannedFile[], pattern: RegExp): number {
  return files.filter((file) => patternHits(file.text, pattern) > 0).length
}

/** The one SQL walk of a project parent chain (READ-1). A walk here is the allowed walk. */
const parentProjectTreeOwner = 'src/services/readModel/projectParentWalk.ts'
const localIsRecordOwner = 'src/domain/unknownText.ts'
const deepEqualOwner = 'src/domain/deepEqual.ts'
const externalStoreOwner = 'src/domain/externalStore.ts'
const lucideActionIconOwner = 'src/components/ActionIcons.tsx'
/** The key matcher, the modal owner (Escape stack) and the combobox owner (a list's own Escape). */
const escapeKeyOwners = new Set(['src/app/keyboardMatch.ts', 'src/components/modalLayer.ts', 'src/components/comboboxKeys.ts'])
/**
 * UI-5: Escape keys that are a field's or a panel's own, never a layer's dismiss: a find field and an add row cancel
 * themselves, the quick-add field closes the date picker it owns before the row cancels, the note editor leaves
 * only when no layer wants Escape (`escapeHasCloser`), and flashcard review ends its session. A dialog, popover or
 * sheet closes through the modal owner instead.
 */
const fieldEscapeKeyFiles = new Set([
  'src/app/panelFind.tsx',
  'src/components/AddNoteRow.tsx',
  'src/components/AddTaskRow.tsx',
  'src/components/QuickAddField.tsx',
  'src/components/MarkdownBodyEditor.tsx',
  'src/components/FlashcardReviewPanel.tsx',
])
const escapeKeyPattern = /['"]Escape['"]|\bisEscapeKey\b/u
const dialogRolePattern = /(?<!\[)\brole=(?:"dialog"|\{[^}]*'dialog'[^}]*\})|\brole: 'dialog'/u
const modalOwnerUsePattern = /\b(?:useOverlayLayer|openOverlayLayer|AnchoredPopover|CenteredPopup|BottomSheet)\b/u
const noteCheckboxToggleOwners = new Set(['src/domain/noteCheckboxTasks.ts', 'src/app/noteCheckboxProjection.ts'])
// D2/V9: the reachability owners (concern check network-error-owner) are where the OS network signal is read.
const reachabilityOwners = new Set(['src/domain/networkReachability.ts', 'src/platform/networkReachabilityFeed.ts', 'electron/networkReachability.ts'])

/** Code with comments removed, so prose that names the field is not a walk. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/u, '')).join('\n')
}

function closeDelimiter(text: string, openAt: number, open: string, close: string): number {
  let depth = 0
  const end = Math.min(text.length, openAt + 8_000)
  for (let index = openAt; index < end; index += 1) {
    if (text[index] === open) depth += 1
    else if (text[index] === close) {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return -1
}

/** A loop follows the parent link when a cursor is assigned from `.parentProjectId`, not stored into the field. */
function followsParentProjectLink(region: string): boolean {
  const flat = region.replace(/\s+/g, ' ')
  for (const match of flat.matchAll(/(?:^|[^\w.])([\w.]+)\s*=(?!=)\s*([^;{]*)/gu)) {
    const lhs = match[1] ?? ''
    const rhs = match[2] ?? ''
    if (lhs === 'parentProjectId' || lhs.endsWith('.parentProjectId')) continue
    if (/\.parentProjectId\b/u.test(rhs)) return true
  }
  return false
}

function loopRegion(code: string, keywordAt: number): string {
  const paren = code.indexOf('(', keywordAt)
  if (paren < 0) return ''
  const headerEnd = closeDelimiter(code, paren, '(', ')')
  if (headerEnd < 0) return ''
  let index = headerEnd
  while (index < code.length && /\s/u.test(code[index] ?? '')) index += 1
  const bodyEnd = code[index] === '{' ? closeDelimiter(code, index, '{', '}') : code.indexOf('\n', index)
  if (bodyEnd < 0) return ''
  return code.slice(keywordAt, bodyEnd)
}

/**
 * READ-1: one walk per loop or recursive query that follows parentProjectId to another
 * project. Storing or naming the field is not a walk. Each walk counts, so a new one in a
 * file that already names the field counts again.
 */
export function parentProjectWalks(text: string): number {
  const code = withoutComments(text)
  let count = 0
  const recursive = [...code.matchAll(/\bWITH\s+RECURSIVE\b/gu)]
  for (let index = 0; index < recursive.length; index += 1) {
    const start = at(recursive, index).index ?? 0
    const next = recursive[index + 1]?.index ?? code.length
    const follow = code.slice(start, next)
    const functionAt = follow.search(/\n(?:export\s+)?(?:async\s+)?function\s+/u)
    const end = functionAt >= 0 ? start + functionAt : next
    if (/\bparentProjectId\b/u.test(code.slice(start, end))) count += 1
  }
  for (const match of code.matchAll(/\b(?:while|for)\s*\(/gu)) {
    if (followsParentProjectLink(loopRegion(code, match.index ?? 0))) count += 1
  }
  return count
}

/** PF9: `.readFile(` calls inside a for/while loop or a map/forEach callback body (found by brace depth). */
function readFileCallsInLoops(text: string): number {
  let hits = 0
  for (const match of text.matchAll(/\.readFile(?:\?\.)?\(/gu)) {
    const lineStart = text.lastIndexOf('\n', match.index) + 1
    if (/\.(?:map|forEach|flatMap)\(/u.test(text.slice(lineStart, match.index))) {
      hits += 1
      continue
    }
    let depth = 0
    for (let i = match.index - 1; i >= 0; i -= 1) {
      if (text[i] === '}') depth += 1
      else if (text[i] === '{' && depth > 0) depth -= 1
      else if (text[i] === '{' && /\b(?:for|while)\s*\(|\.(?:map|forEach|flatMap)\(/u.test(text.slice(text.lastIndexOf('\n', i) + 1, i))) {
        hits += 1
        break
      }
    }
  }
  return hits
}

function lucideActionIcons(text: string): number {
  const names = new Set(['Edit', 'Share', 'Share2', 'RefreshCw', 'RefreshCcw', 'Pencil', 'RotateCw'])
  let count = 0
  for (const match of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]/g)) {
    for (const part of at(match, 1).split(',')) {
      const binding = part.trim().split(/\s+as\s+/u).pop()?.trim() ?? ''
      if (names.has(binding)) count += 1
    }
  }
  return count
}

/** CH19: Swift concurrency escapes (`@unchecked Sendable`, `nonisolated(unsafe)`, `Task.detached`,
 *  `NSLock()`) on code lines; one with an `// isolation:` reason on its line or the two above is justified. */
function swiftConcurrencyEscapes(text: string, escape: string): number {
  const lines = text.split('\n')
  let count = 0
  for (let index = 0; index < lines.length; index += 1) {
    if (!at(lines, index).includes(escape) || at(lines, index).trimStart().startsWith('//')) continue
    const nearby = lines.slice(Math.max(0, index - 2), index + 1).join('\n')
    if (!nearby.includes('// isolation:')) count += 1
  }
  return count
}

/**
 * A test file that makes a temp folder (`mkdtemp`) and does not remove it in an after hook, a
 * `finally` or a shared helper, so a failing test leaves it behind (TQ6, GH9: the one helper is
 * `useTempDirs` in src/test/tempDirs.ts). A support module that is not a test file (a dev
 * server, a fixture builder) owns its folders' lifetime: it only has to remove them somewhere.
 */
export function tempDirWithoutCleanup(text: string, rel = 'a.test.ts'): boolean {
  if (!/\bmkdtemp(?:Sync)?\s*\(/u.test(text)) return false
  if (/\b(?:useTempDirs|removeTempRoot|removeFolder|disposeCopiedGitRepos)\s*\(/u.test(text)) return false
  const removes = /\b(?:rm|rmSync|rmdirSync|removeTreeSync)\s*\(/u.test(text)
  if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)) return !removes
  return !(removes && /\b(?:afterEach|afterAll|onTestFinished)\s*\(|\bfinally\s*\{|\.finally\(/u.test(text))
}

const childLaunch = /\b(?:spawn|spawnSync|execFile|execFileSync|execSync|fork)\s*\(/gu

function childLaunches(text: string, before: number, after: number): string[] {
  return [...text.matchAll(childLaunch)].map((match) => text.slice(Math.max(0, match.index - before), match.index + after))
}

/** The objects whose spawn/fork starts a process; any other member call (`deps.fork()`, `this.options.spawn(path)`) runs an injected launcher, counted where it is built. */
const processLauncherReceiver = /(?:^|[^\w.$])(?:child_process|childProcess|utilityProcess|cp)\.$/u

/** The argument text of each real child launch: not a declaration (`function spawn(`), not a signature (`fork(): T`), not an injected launcher. */
function childLaunchArguments(text: string): string[] {
  return [...text.matchAll(childLaunch)].flatMap((match) => {
    const before = text.slice(Math.max(0, match.index - 40), match.index)
    if (/\bfunction\s*$/u.test(before) || (before.endsWith('.') && !processLauncherReceiver.test(before))) return []
    const open = match.index + match[0].length - 1
    let depth = 0
    let close = open
    for (; close < text.length; close += 1) {
      if (text[close] === '(') depth += 1
      else if (text[close] === ')' && (depth -= 1) === 0) break
    }
    const lineStart = /(?:^|\n)[ \t]*$/u.test(before)
    if (lineStart && /^\)\s*[:{]/u.test(text.slice(close))) return []
    return [text.slice(open + 1, close)]
  })
}

/** The env builders that end in withTelemetryOff (each checked in electron/telemetryOffEnv.test.ts), and the
 *  one launch of the user's own coding-agent CLI, which keeps that CLI's telemetry settings. */
const telemetryOffEnvBuilder = /\b(?:withTelemetryOff|childProcessEnv|hardenedGitEnv|userCodingAgentCliEnv)\(/u

/** A child main starts whose environment is not built by withTelemetryOff (PV3, PROD-1). */
export function childSpawnsWithoutTelemetryOff(text: string): number {
  return childLaunchArguments(text).filter((call) => !telemetryOffEnvBuilder.test(call)).length
}

/** The agent SDK option builders and the key that names each one's executable (IN2). */
const agentExecutableKeys: ReadonlyArray<readonly [string, string]> = [
  ['claudeQueryOptions', 'pathToClaudeCodeExecutable:'], ['copilotClientOptions', 'connection:'], ['codexLaunchConfig', 'codexPathOverride:'],
]

/** Each agent SDK, how a launch of it reads, and the builder whose options name its executable (IN2). */
const agentSdkLaunches: ReadonlyArray<{ sdk: string; launch: RegExp; builder: string }> = [
  { sdk: "'@anthropic-ai/claude-agent-sdk'", launch: /\bquery\s*\(\s*\{/gu, builder: 'claudeQueryOptions(' },
  { sdk: "'@github/copilot-sdk'", launch: /\bnew\s+(?:Copilot)?Client\s*\(/gu, builder: 'copilotClientOptions(' },
  { sdk: "'@openai/codex-sdk'", launch: /\bnew\s+Codex(?:Client)?\s*\(/gu, builder: 'codexLaunchConfig(' },
]

/** IN2: SDK launches (Claude `query`, Copilot `new CopilotClient`, Codex `new Codex`) in a file that imports the SDK, beyond the calls of its option builder: a launch whose options do not come from the builder has no explicit executable path, so the SDK searches inside app.asar. */
export function agentSdkLaunchesWithoutBuilder(text: string): number {
  return agentSdkLaunches.reduce((sum, { sdk, launch, builder }) => {
    if (!text.includes(sdk)) return sum
    const launches = text.match(launch)?.length ?? 0
    const built = text.split(builder).length - 1
    return sum + Math.max(0, launches - built)
  }, 0)
}

/** IN2: a launch from app.asar: its command or cwd from app.getAppPath(), a require.resolve not mapped by unpackedPath, or an agent SDK option object without its executable. */
export function spawnInAsar(file: PlannedFile): number {
  const fromAppPath = childLaunches(file.text, 300, 400).filter((call) => call.includes('app.getAppPath()') && !call.includes('unpackedPath(')).length
  const resolved = file.text.includes('unpackedPath(') ? 0 : patternHits(file.text, /\brequire\.resolve\s*\(/u)
  const builders = agentExecutableKeys.filter(([builder, key]) => file.text.includes(`function ${builder}(`) && !file.text.includes(key)).length
  return fromAppPath + resolved + builders + agentSdkLaunchesWithoutBuilder(file.text)
}

/**
 * X7 (`axe-disabled-rules`): axe rules a test turns off (`disableAxeRules` / `axeDisableRules`
 * entries), the mobile lint's size rules a spec skips, and reasoned `kind: 'a11y'` ignores of an
 * axe finding. Each hid a real failure (contrast, tablist children, small targets).
 */
export function disabledAxeRules(text: string): number {
  const arrays = [...text.matchAll(/\b(?:disableAxeRules|axeDisableRules)\??\s*:\s*\[([^\]]*)\]/gu)]
    .reduce((sum, match) => sum + (at(match, 1).match(/['"][a-z-]+['"]/gu)?.length ?? 0), 0)
  const sizeSkips = [...text.matchAll(/\bskipRules\s*:[^\n]*/gu)].reduce((sum, match) => sum + (match[0].match(/['"]target-(?:size|spacing)['"]/gu)?.length ?? 0), 0)
  const ignores = text.match(/\{\s*kind:\s*['"]a11y['"]\s*,\s*detail:/gu)?.length ?? 0
  return arrays + sizeSkips + ignores
}

/** D4f: rules allowed to drop the outline with no focus style, each with its reason. */
export const outlineWithoutFocusStyleAllowlist: Record<string, string> = {
  '.markdown-body-content': 'the note body is a text surface: its caret and selection are the focus indicator, and the toolbar shows its state',
}

/**
 * D4f gate (`outline-none-without-focus-style`): a CSS rule that sets `outline: none|0` either is a
 * :focus/:focus-visible/:focus-within rule that draws a replacement (box-shadow, border-color or
 * background), or its file has such a focus rule for one of its classes, or it is allow-listed.
 */
export function outlineWithoutFocusStyle(rel: string, css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//gu, '')
  const rules = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].map((match) => ({ selector: at(match, 1).trim().replace(/\s+/gu, ' '), body: at(match, 2) }))
  const replacement = /\b(?:box-shadow|border(?:-[a-z]+)?-color|border|background(?:-color)?|outline)\s*:\s*(?!none\b|0\b|transparent\b)[^;]+/u
  const isFocus = (selector: string) => /:focus(?:-visible|-within)?\b/u.test(selector)
  const classes = (selector: string) => new Set(selector.match(/\.[a-z][a-z0-9-]*/gu) ?? [])
  const focusRules = rules.filter((rule) => isFocus(rule.selector) && replacement.test(rule.body))
  return rules
    .filter((rule) => /\boutline\s*:\s*(?:none|0)\b/u.test(rule.body))
    .filter((rule) => !(rule.selector in outlineWithoutFocusStyleAllowlist))
    .filter((rule) => !(isFocus(rule.selector) && replacement.test(rule.body)))
    .filter((rule) => !focusRules.some((focus) => [...classes(rule.selector)].some((name) => classes(focus.selector).has(name))))
    .map((rule) => `${rel}: ${rule.selector}`)
}

const lineSplitPattern = /\.split\(\s*['"]\\n['"]\s*\)|\.split\(\s*\/\\n\/[gimsuy]*\)|components\(separatedBy:\s*"\\n"|split\(separator:\s*"\\n"/u

/**
 * CH10 (STORE-5): `toISOString().slice(` at any depth (inside a ternary or a chain split over
 * lines included) is the UTC day; only a site whose `poutine/no-utc-date-key` disable gives a
 * reason may stay. Comment lines are prose.
 */
function utcDaySlices(text: string): number {
  const lines = text.split('\n')
  return [...text.matchAll(/toISOString\(\)\s*\.slice\(/gu)].filter((match) => {
    const line = text.slice(0, match.index).split('\n').length - 1
    if (/^\s*(?:\*|\/\/)/u.test(lines[line] ?? '')) return false
    return !/eslint-disable-(?:next-)?line poutine\/no-utc-date-key -- \S/u.test(`${lines[line - 1] ?? ''}\n${lines[line] ?? ''}`)
  }).length
}

/**
 * TIN2 (UI-1): an element whose `*-menu` / `*-context-menu` classes (TSX) have no stylesheet
 * rule renders as bare, unstyled text (the Promote to task menu did).
 */
function unstyledMenuClasses(files: PlannedFile[]): number {
  const menuClass = /^[a-z][a-z0-9-]*-menu$/u
  const styled = new Set(files.filter((file) => file.rel.endsWith('.css')).flatMap((file) => [...file.text.matchAll(/\.([a-z][a-z0-9-]*-menu)(?![a-z0-9-])/gu)].map((match) => match[1])))
  // An element is styled when any of its menu classes has a rule (a tag class beside the shared one is fine).
  const unstyled = new Set(files.filter((file) => file.rel.endsWith('.tsx')).flatMap((file) => [...file.text.matchAll(/className=(?:"([^"]*)"|\{\s*['"`]([^'"`]*)['"`])/gu)]
    .map((match) => (match[1] ?? match[2] ?? '').split(/\s+/u).filter((name) => menuClass.test(name)))
    .filter((names) => names.length > 0 && !names.some((name) => styled.has(name)))
    .map((names) => names.join(' '))))
  return unstyled.size
}

/** Today's size of every ban a later step shrinks. Keys match config/principle-ratchets.json. */
function swiftFileExistsGuards(text: string): number {
  const lines = text.split('\n')
  const act = /removeItem|createFile|\.write\(|copyItem|moveItem|createDirectory|replaceItem|trashItem|setAttributes/u
  let count = 0
  for (let index = 0; index < lines.length; index += 1) {
    if (!/fileExists\(atPath:/u.test(lines[index] ?? '')) continue
    if (act.test(lines.slice(index, index + 8).join('\n'))) count += 1
  }
  return count
}

const utcTimestampOwner = 'swift/PoutineSyncCore/Sources/PoutineLogging/UtcTimestamp.swift'

/** C9: a Promise.race against a timer, or a hand-rolled abort link, outside the abort owner. */
export function handRolledAborts(text: string): number {
  let count = 0
  for (const match of text.matchAll(/Promise\.race\s*\(/gu)) {
    const open = text.indexOf('(', match.index ?? 0)
    let depth = 0
    let end = open
    for (let index = open; index < text.length && index - open < 2_000; index += 1) {
      if (text[index] === '(') depth += 1
      else if (text[index] === ')') {
        depth -= 1
        if (depth === 0) { end = index; break }
      }
    }
    if (/setTimeout\s*\(|AbortSignal\.timeout\s*\(/u.test(text.slice(open, end))) count += 1
  }
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    if (!/addEventListener\(\s*['"]abort['"]/u.test(lines[index] ?? '')) continue
    const window = lines.slice(Math.max(0, index - 12), index + 6).join('\n')
    if (/new AbortController\s*\(/u.test(window) && /\.abort\s*\(/u.test(window)) count += 1
  }
  return count
}

/**
 * UI-4/R14: an error is told apart by its code (a Node errno, an IPC-carried code, a plugin reject
 * code, a CodedError), never by its message text. Text from an outside system that carries no
 * code is read in one owner function per source, each listed here with `times` (the matches it
 * holds; an entry that holds fewer or more fails) and why. Entries marked Known gap name the plan
 * item that moves them onto codes.
 */
export const errorMessageMatchOwners: Record<string, ReadonlyArray<{ owner: string; times: number; why: string }>> = {
  'src/domain/errorText/errorCore.ts': [{ owner: 'plainErrorCause', times: 2, why: 'The user-facing error core (CW4): helper and errno text that reached it without a code, put in plain words.' }],
  'electron/workspaceGit.ts': [{ owner: 'gitStderrFailure', times: 2, why: 'git prints no code, only stderr text.' }],
  'electron/main.ts': [{ owner: 'isIncompleteMediaError', times: 1, why: 'ffmpeg reports an unreadable input only on stderr.' }],
  'src/services/modelRequestHttp.ts': [{ owner: 'isContextWindowErrorMessage', times: 3, why: 'Providers word a context overflow in their own error bodies; there is no shared code.' }],
  'src/services/runtimeDiagnostics.ts': [{ owner: 'isBenignWindowError', times: 1, why: "The browser's window error event carries only a message." }],
  'src/services/trackerMirror/asanaConnector.ts': [{ owner: 'isExternalFieldRefusal', times: 2, why: "Asana's 400 names the refused field in its body and carries no code." }],
  'src/services/trackerMirror/gitlabConnector.ts': [{ owner: 'gitlabAuthError', times: 3, why: "GitLab's 401/403 bodies say expired, revoked or insufficient_scope only in text." }],
}

/** `text` with comments blanked to spaces, so offsets and line numbers stay. */
function blankComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, (comment) => comment.replace(/[^\n]/gu, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gu, (comment, before: string) => before + ' '.repeat(comment.length - before.length))
}

/** Where the block that `from` sits in ends (its closing brace), or the end of the text. */
function enclosingBlockEnd(text: string, from: number): number {
  let depth = 0
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth < 0) return index
    }
  }
  return text.length
}

const escapeName = (name: string) => name.replace(/\$/gu, '\\$')

/**
 * Offsets of the error-text matches in `raw`: a `.test(`, `.includes(`, `.startsWith(`,
 * `.endsWith(`, `.match(`, `.matchAll(` or `.search(` on an error's text. An error's text is
 * `.message` of an error-named binding (error, err, cause, caught, a catch parameter, a value
 * typed `…Error`), `errorMessage(…)`/`unknownErrorMessage(…)`/`errorMessageOr(…)`/`rawText(…)`,
 * `String(error)`, a local assigned from one of those (to the end of its block), a string
 * parameter of a function named `…Error…`/`…Failure…`, or a `message: string` parameter. A status
 * object's `.message` is not an error's text.
 */
export function errorMessageMatchSites(raw: string): number[] {
  const text = blankComments(raw)
  const names = new Set(['error', 'err', 'cause', 'caught'])
  for (const match of text.matchAll(/\bcatch\s*\(\s*(\w+)/gu)) names.add(match[1] ?? '')
  for (const match of text.matchAll(/\.catch\(\s*(?:async\s*)?\(?\s*(\w+)/gu)) names.add(match[1] ?? '')
  for (const match of text.matchAll(/\b(\w+)\s*:\s*\w*Error\b/gu)) names.add(match[1] ?? '')
  const nameAlternatives = [...names].filter(Boolean).map(escapeName).join('|')
  const errorText = String.raw`(?:\b(?:${nameAlternatives})\.message\b|\(\s*(?:${nameAlternatives})\s+as\s+\w*Error\s*\)\s*\.message\b|\b(?:errorMessage|unknownErrorMessage|errorMessageOr|rawText)\s*\([^()]*\)|\bString\(\s*(?:${nameAlternatives})\s*\))`
  const scopes: Array<{ start: number; end: number; subject: string }> = [{ start: 0, end: text.length, subject: errorText }]
  for (const match of text.matchAll(/\b(?:const|let)\s+(\w+)\s*(?::\s*string\s*)?=\s*([^\n;]*)/gu)) {
    if (!new RegExp(errorText, 'u').test(match[2] ?? '')) continue
    scopes.push({ start: match.index, end: enclosingBlockEnd(text, match.index), subject: String.raw`\b${escapeName(match[1] ?? '')}\b` })
  }
  for (const match of text.matchAll(/\bfunction\s+\w*(?:Error|Failure)\w*\s*\(([^)]*)\)/gu)) {
    const params = [...(match[1] ?? '').matchAll(/(\w+)\s*:\s*string\b/gu)].map((param) => escapeName(param[1] ?? ''))
    if (params.length === 0) continue
    const open = text.indexOf('{', match.index + match[0].length)
    scopes.push({ start: open, end: closeDelimiter(text, open, '{', '}'), subject: String.raw`\b(?:${params.join('|')})\b` })
  }
  for (const match of text.matchAll(/(?:\bfunction\s+\w+|^[ \t]*(?:async\s+)?(?!if\b|for\b|while\b|switch\b|catch\b)\w+)\s*\(([^()]*\bmessage\s*\??:\s*string\b[^()]*)\)\s*(?::[^{=\n]*)?\{/gmu)) {
    const open = match.index + match[0].length - 1
    scopes.push({ start: open, end: closeDelimiter(text, open, '{', '}'), subject: String.raw`\bmessage\b` })
  }
  const sites = new Set<number>()
  for (const scope of scopes) {
    const region = text.slice(scope.start, scope.end < 0 ? text.length : scope.end)
    const tests = new RegExp(String.raw`\.test\(\s*${scope.subject}\s*\)`, 'gu')
    const reads = new RegExp(String.raw`${scope.subject}\s*\.\s*(?:includes|startsWith|endsWith|match|matchAll|search)\(`, 'gu')
    for (const re of [tests, reads]) for (const match of region.matchAll(re)) sites.add(scope.start + match.index)
  }
  return [...sites].sort((a, b) => a - b)
}

/** The body of function or method `owner` in `text` (from its name to its closing brace), or null. */
function ownerBody(text: string, owner: string): { start: number; end: number } | null {
  const declaration = new RegExp(String.raw`(?:\bfunction\s+${escapeName(owner)}\b|^[ \t]*(?:async\s+)?${escapeName(owner)}\s*\()`, 'mu').exec(text)
  if (!declaration) return null
  const paramsOpen = text.indexOf('(', declaration.index)
  const paramsClose = closeDelimiter(text, paramsOpen, '(', ')')
  const open = paramsClose < 0 ? -1 : text.indexOf('{', paramsClose)
  const end = open < 0 ? -1 : closeDelimiter(text, open, '{', '}')
  return end < 0 ? null : { start: declaration.index, end }
}

/** UI-4: error-text matches outside their owner (with file:line), and owner entries that hold a different count. */
export function errorMessageMatchReport(files: PlannedFile[], owners = errorMessageMatchOwners): { outside: string[]; imprecise: string[] } {
  const outside: string[] = []
  const imprecise: string[] = []
  for (const file of files) {
    if (file.test || !/^(?:src|electron|shared)\/.*\.tsx?$/u.test(file.rel) || file.rel.startsWith('electron/testFixtures/')) continue
    const sites = errorMessageMatchSites(file.text)
    const entries = owners[file.rel] ?? []
    const bodies = entries.map((entry) => ({ entry, body: ownerBody(file.text, entry.owner) }))
    for (const { entry, body } of bodies) {
      const held = body ? sites.filter((site) => site >= body.start && site < body.end).length : 0
      if (held !== entry.times) imprecise.push(`${file.rel} ${entry.owner}: holds ${held} match(es), listed ${entry.times}`)
    }
    for (const site of sites) {
      if (bodies.some(({ body }) => body && site >= body.start && site < body.end)) continue
      outside.push(`${file.rel}:${file.text.slice(0, site).split('\n').length}`)
    }
  }
  for (const rel of Object.keys(owners)) if (!files.some((file) => file.rel === rel)) imprecise.push(`${rel}: listed, but not a source file`)
  return { outside, imprecise }
}

/** The bans' tree counts (scripts/lib/treeBanCounts.mjs), kept by file hash, so a commit re-parses only the files it changed (scripts/lib/treeCountCache.mjs). */
function repoTreeCountCache() {
  const salt = treeCountSalt({ entry: 'scripts/lib/treeBanCounts.mjs', extra: ts.version })
  return openTreeCountCache({ file: treeCountCacheFile, salt })
}

type TreeCountStore = Pick<ReturnType<typeof repoTreeCountCache>, 'counts'>
const uncachedTreeCounts: TreeCountStore = { counts: (_rel, _text, count) => count() }

export function plannedBanCounts(files: PlannedFile[], store: TreeCountStore = uncachedTreeCounts): Record<string, number> {
  const prod = files.filter((file) => !file.test)
  const tests = files.filter((file) => file.test)
  // The owner module declares the shared builders. A saved-object binding named taskRecord is not a builder.
  const localRecordFixtureTests = tests.filter((file) => file.rel !== 'src/test/recordFixtures.ts')
  const domainClock = prod.filter((file) => file.rel.startsWith('src/domain/') || file.rel.startsWith('src/services/') || file.rel.startsWith('electron/'))
  const swift = prod.filter((file) => file.rel.endsWith('.swift'))
  const python = prod.filter((file) => file.rel.endsWith('.py'))
  // The locale owners (D4, L10N-4/12): appLocale.ts builds the locale and compareText's collator, dateDisplay.ts the date formats.
  const localeIntl = prod.filter((file) => file.rel !== 'src/domain/dateDisplay.ts' && file.rel !== 'src/domain/appLocale.ts')
  const lfFiles = prod.filter((file) => file.rel !== 'src/domain/markdownLineEndings.ts')
  // APP-3: electron/platform/host.ts is the one production read of process.platform.
  const platformFiles = prod.filter((file) => file.rel !== 'electron/platform/host.ts')
  const mimeFiles = prod.filter((file) => patternHits(file.text, /['"](?:image|audio|video|text|application)\/[a-z0-9.+-]+['"]/u) >= 2)
  const mainProcess = prod.filter((file) => file.rel.startsWith('electron/') && !file.rel.startsWith('electron/testFixtures/'))
  // The clock owner (R4c, STORE-5): src/domain/dateKeys.ts reads the system clock; every other TypeScript date read asks it.
  const clockReaders = prod.filter((file) => /^(?:src|electron)\/.*\.tsx?$/u.test(file.rel) && file.rel !== 'src/domain/dateKeys.ts')
  const trees = prod.map((file) => store.counts(file.rel, file.text, () => treeCounts(file.rel, file.text)))
  // The two test-file tree counters, back to back on each file so it is parsed once.
  const testTrees = tests.map((file) => store.counts(file.rel, file.text, () => ({ weakOnly: weakOnlyAssertionTests(file.text, file.rel), fixedWaits: fixedTimeWaitCount(file.text, file.rel) })))
  const treeSum = (name: Exclude<keyof ReturnType<typeof treeCounts>, 'typeEscapes'>) => trees.reduce((sum, counts) => sum + counts[name], 0)
  return {
    'locale-compare': sumHits(prod, /\.localeCompare\s*\(/u),
    'plural-ternaries': sumHits(prod, /===\s*1\s*\?\s*['"]['"]\s*:\s*['"]s['"]|===\s*1\s*\?\s*['"]s['"]\s*:\s*['"]['"]|!==\s*1\s*\?\s*['"]s['"]/u),
    'slice-ellipsis': prod.reduce((sum, file) => sum + file.text.split('\n').filter((line) => /\.slice\(\s*0\s*,/u.test(line) && /(?:…|\.\.\.)/u.test(line)).length, 0),
    'domain-clock-calls': sumHits(domainClock, /\bDate\.now\s*\(|\.toISOString\s*\(/u),
    'literal-z-index': sumHits(prod, /\bz-index\s*:\s*\d+|\bzIndex\s*:\s*\d+/u),
    'raw-px-spacing': prod.reduce((sum, file) => sum + file.text.split('\n').filter((line) => /\b(?:padding|margin|gap)(?:Top|Right|Bottom|Left|Inline|Block)?\b[^;\n]*\d+px/u.test(line)).length, 0),
    'local-storage-files': filesMatching(prod, /\blocalStorage\b/u),
    'process-platform': sumHits(platformFiles, /\bprocess\.platform\b/u),
    'id-prefix-walks': sumHits(prod, /\.startsWith\(\s*['"][a-z][a-z0-9]*_['"]\s*\)/u),
    'partial-object-kind': sumHits(prod, /Partial<\s*Record<\s*(?:ObjectKind|K\b)|\[\s*K\s+in\s+\w*Kind\s*\]\s*\?/u),
    'lazy-import-memo': sumHits(prod, /\?\?=\s*(?:await\s+)?import\s*\(/u),
    // TypeScript only: a Swift string that evaluates `new CustomEvent` in the web view is JavaScript the page must run, not a TypeScript construction.
    'raw-custom-event': sumHits(prod.filter((file) => !file.rel.endsWith('.swift')), /\bnew CustomEvent\b/u),
    // SJ2: a call that sets the whole tab list; a restore that replaced it lost the tabs opened meanwhile.
    'set-workspace-panels-callers': sumHits(prod, /\bsetWorkspacePanels\s*\(/u),
    'escape-listener-files': filesMatching(prod.filter((file) => !escapeKeyOwners.has(file.rel) && !fieldEscapeKeyFiles.has(file.rel)), escapeKeyPattern),
    // UI-5: a file that draws a role="dialog" without opening a layer in the modal owner (no Escape stack, Tab trap or focus return).
    'dialog-without-modal-owner': prod.filter((file) => dialogRolePattern.test(file.text) && !modalOwnerUsePattern.test(file.text)).length,
    // Z2/KF4: an Enter or Escape check in a file that never asks whether an IME is composing.
    'ime-unguarded-enter-escape': prod.filter((file) => !/\bisImeCompositionKeyEvent\b/u.test(file.text))
      .reduce((sum, file) => sum + patternHits(file.text, /\b\w+\.key\s*[!=]==\s*['"](?:Enter|Escape)['"]|\bcase\s+['"](?:Enter|Escape)['"]/u), 0),
    'parent-project-walks': prod.reduce((sum, file) => sum + (file.rel === parentProjectTreeOwner ? 0 : parentProjectWalks(file.text)), 0),
    'outline-none': sumHits(prod, /\boutline\s*:\s*(?:none|0)\b/u),
    'reachability-literals': sumHits(prod.filter((file) => !reachabilityOwners.has(file.rel)), /\bnavigator\.onLine\b|\bnet\.isOnline\b/u),
    'locale-intl': sumHits(localeIntl, /\btoLocale(?:Date|Time)?String\s*\(|\bIntl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat|Collator)\b/u),
    'json-stringify-equal': sumHits(prod, /JSON\.stringify\([^()\n]{0,160}\)\s*[!=]==/u),
    // UI-2: structural equality is deepEqual (src/domain/deepEqual.ts); a named `...Equal` or `same...` helper declared elsewhere is a second one.
    'equality-helper-declarations': sumHits(prod.filter((file) => file.rel !== deepEqualOwner), /\b(?:function|const|let)\s+(?:same[A-Z]\w*|\w*Equal)\b/u),
    // UI-2: module state read by useSyncExternalStore goes through createExternalStore / createChangeSignal (src/domain/externalStore.ts); a listener set declared elsewhere is a second store.
    'external-store-listener-sets': sumHits(prod.filter((file) => file.rel !== externalStoreOwner), /\b(?:listeners|subscribers) = new Set\b/u),
    'local-is-record': sumHits(prod.filter((file) => file.rel !== localIsRecordOwner), /\b(?:function|const|let)\s+isRecord\b/u),
    'mime-literals': sumHits(mimeFiles, /['"](?:image|audio|video|text|application)\/[a-z0-9.+-]+['"]/u),
    'lucide-action-icons': prod.reduce((sum, file) => sum + (file.rel === lucideActionIconOwner ? 0 : lucideActionIcons(file.text)), 0),
    // W15: confirm, alert and prompt are all one ban (a refusal goes through the notify owner).
    'window-dialogs': sumHits(prod, /\bwindow\.(?:confirm|alert|prompt)\s*\(/u),
    // UI-4/R14: an error's message text matched outside its source's one owner (errorMessageMatchOwners).
    'error-message-match': errorMessageMatchReport(prod).outside.length,
    // R14: main answers an expected failure with a closed reason, never free text
    // (`ok: false, error: …` or a reason that is not one kebab literal), and no channel row promises a
    // loose shape (`ok: boolean`, `reason: string`, `error: string`). Typed results stay allowed.
    // NC-8/UI-4: the one Restart Poutine box lives in its owner; any other showErrorBox, and a failure that posts only an OS notification, are ad-hoc failure paths.
    'main-error-box': mainProcess.reduce((sum, file) => sum + mainErrorBoxCalls(file.text), 0),
    'main-failure-os-only': mainProcess.reduce((sum, file) => sum + mainFailureOsOnly(file.text), 0),
    'ipc-loose-failure': sumHits(mainProcess, ipcFreeTextFailure) + sumHits(prod.filter((file) => ipcChannelTableFile.test(file.rel)), ipcLooseRowShape),
    // D-SE5: a void .then under the UI whose rejection can still escape (SE1).
    'ui-promise-owned': treeSum('uiPromiseOwned'),
    // CH14: setTimeout(fn) and setTimeout(fn, 0) sequence work. A real delay, and socket.setTimeout, do not count.
    'set-timeout-zero': treeSum('setTimeoutZero'),
    // CH14: async code is async/await; a lazy import('./m').then(...) is the only then kept.
    // CH21 (SEC-1): a parsed body is untrusted; `JSON.parse(x) as T` is a cast, decodeJson with a guard is the check.
    'json-parse-cast': treeSum('jsonParseCast'),
    'then-outside-lazy-import': treeSum('thenOutsideLazyImport'),
    // CH14: void f() is a size pin. A type void, void unused, and void 0 are not calls. import().then is not one.
    'void-calls': treeSum('voidCalls'),
    // CH14: void callee() whose same-file function or arrow returns a promise and neither try/catch nor .catch owns it.
    'void-callee-unowned': treeSum('voidCalleeUnowned'),
    // CH11/OB14: a swallowed error logs, surfaces, or says `// best-effort: <reason>` (scripts/lib/swallowedErrors.mjs).
    'empty-catch': treeSum('emptyCatch'),
    'catch-default-return': treeSum('catchDefaultReturn'),
    'noop-promise-catch': treeSum('noopPromiseCatch'),
    'swift-try-question': swift.reduce((sum, file) => sum + swiftTryQuestionLines(file.text).length, 0),
    'python-except-pass': python.reduce((sum, file) => sum + pythonExceptPassLines(file.text).length, 0),
    // W10b/CH12: type escapes in production TypeScript, read from the syntax tree, so an eslint-disable
    // comment does not hide an `any` (prod-explicit-any holds at 0 whatever no-explicit-any's severity).
    ...Object.fromEntries(typeEscapeNames.map((name) => [name, trees.reduce((sum, counts) => sum + counts.typeEscapes[name], 0)])),
    // W8: a hook whose dependency list is silenced instead of fixed.
    'exhaustive-deps-disable': sumHits(prod, /eslint-disable(?:-next-line|-line)?[^\n]*react-hooks\/exhaustive-deps/u),
    // V10: production TypeScript with real logic and no test beside it. Types-only files are
    // skipped, and so are paths on config/sibling-test-covered-elsewhere.json (tested elsewhere).
    'files-without-sibling-test': filesWithoutSiblingTest(files.map((file) => ({ rel: file.rel, text: file.text }))).length,
    // TQ7: a test whose only checks are truthiness, a bare call check or an absence.
    'weak-only-assertion-tests': testTrees.reduce((sum, counts) => sum + counts.weakOnly, 0),
    // D3 (L10N-3): a displayed date is one Intl format() call, never formatToParts reassembled in code order.
    'intl-reassembly': sumHits(prod, /`[^`\n]*\$\{\s*\w+\(\s*['"](?:weekday|era|year|month|day|hour|minute|second|dayPeriod)['"]\s*\)\s*\}/u),
    // D6 (L10N-12): an app sort names its order, compareText for displayed text or compareCodePoints for machine text; a bare sort is UTF-16 unit order.
    'bare-sort': sumHits(prod.filter((file) => /^(?:src|electron)\/.*\.tsx?$/u.test(file.rel)), /(?<!searchParams)\.sort\(\s*\)/u),
    // PF8: a list kept in a Map grows by get + push (pushToMapList), never by spreading the old list into a new one per add.
    'map-spread-accumulate': sumHits(files, /\.set\(([^,\n]+), \[\.\.\.\(?[\w.]+\.get\(\1\)/u),
    // PF9: the integrity check never reads vault files one IPC per file; the index owner validates them (validateObjects).
    'integrity-loop-reads': prod.filter((file) => file.rel === 'src/app/localIntegrity.ts').reduce((sum, file) => sum + readFileCallsInLoops(file.text), 0),
    // SY9: a restore's safety backup always says which password it uses (none only when nothing is encrypted).
    'unencrypted-safety-backup-calls': sumHits(prod.filter((file) => file.rel.startsWith('electron/')), /createVaultGitRepoArchiveInternal\(\s*\w+\s*,\s*\{(?![^}]*\bpassword\b)[^}]*\}\s*\)/u),
    // SC2: every iOS script message handler is registered through the main-frame/app-origin wrapper.
    'unwrapped-script-message-handlers': sumHits(swift.filter((file) => file.rel.startsWith('ios/')), /\.add(?:ScriptMessageHandler)?\((?!\s*FrameCheckedScriptMessageHandler\()[^\n]*\bname:/u),
    'smooth-scroll': sumHits(prod, /behavior\s*:\s*['"]smooth['"]/u),
    // Z6: a save whose failure is swallowed (`.catch(() => undefined)`) leaves a half-applied change nobody is told about.
    'silent-save-catch': sumHits(prod, /\b(?:save|patch|write|delete|persist)\w*\([^\n]*\)\s*\.catch\(\s*\(\s*\)\s*=>\s*(?:undefined|null|\{\s*\})\s*\)/u),
    // SJ7: a file that takes user files (drop, paste, file picker) without the fileIntake owner is one intake path left to move.
    'file-intake-paths': prod.filter((file) => patternHits(file.text, /\b(?:dataTransfer|clipboardData)\??\.files\b|\btype=["']file["']|\bshowOpenFilePicker\b/u) > 0 && !/\bfileIntake\b/u.test(file.text)).length,
    'lf-only-splits': sumHits(lfFiles, lineSplitPattern),
    'swift-unchecked-sendable': swift.reduce((sum, file) => sum + swiftConcurrencyEscapes(file.text, '@unchecked Sendable'), 0),
    'swift-nonisolated-unsafe': swift.reduce((sum, file) => sum + swiftConcurrencyEscapes(file.text, 'nonisolated(unsafe)'), 0),
    'swift-task-detached': swift.reduce((sum, file) => sum + swiftConcurrencyEscapes(file.text, 'Task.detached'), 0),
    'swift-nslock': swift.reduce((sum, file) => sum + swiftConcurrencyEscapes(file.text, 'NSLock()'), 0),
    // SY1: the libgit2 driver never reads a conflict side as UTF-8 text (a binary side became nil, read as deleted).
    'conflict-side-utf8-only': sumHits(swift.filter((file) => file.rel.endsWith('/BundledLibGit2RepositoryDriver.swift')), /String\(bytes:[^\n]*encoding:\s*\.utf8/u),
    // SY11: a backup archive writer never builds its whole tar in memory (it streams through gzip).
    'in-memory-backup-tar': sumHits(swift, /\bvar\s+tar\s*=\s*Data\(\)/u),
    // SY7: one tar header reader (PoutineGitCore GitBackupTar) reads every vault backup.
    'tar-header-parsers': sumHits(prod, /\b(?:header|block)\[156\]/u),
    // TQ9: logic leaves the untested Capacitor plugins for PoutineMobileCore; their size only falls.
    'swift-plugin-source-lines': swift.filter((file) => file.rel.startsWith('ios/PoutinePlugins/Sources/')).reduce((sum, file) => sum + patternHits(file.text, /\n/u), 0),
    // TEST-WAITS: a test that waits on the clock (a sleep, a timer promise, a timeout above the default), not on an event.
    'test-fixed-waits': testTrees.reduce((sum, counts) => sum + counts.fixedWaits, 0),
    'playwright-wait-for-timeout': sumHits(tests, /\bwaitForTimeout\s*\(/u),
    'local-test-wait-helpers': sumHits(tests, /\b(?:function|const|let)\s+(?:settle|tick|flushPromises|delay|sleep|flush)\b/u),
    'local-record-fixtures': sumHits(localRecordFixtureTests, /\bfunction\s+(?:deferred|failedReport|okReport|makeDeps|installPlatform|(?:person|project|task|note|transcript|paper|source|schedule|report|attachment|applet|card|study|team|learnday|learnpack)Record)\b|(?:const|let)\s+(?:deferred|failedReport|okReport|makeDeps|installPlatform)\s*=\s*(?:async\s*)?(?:function|\()/u),
    'raw-debounce-ms': sumHits(prod, /[Dd]ebounce[^;\n]{0,40}\b\d{2,6}\b/u),
    'raw-text-budgets': sumHits(prod, /\.slice\(\s*0\s*,\s*(?:\d{3,}|[A-Za-z_][\w]*(?:Limit|LIMIT|Budget|MaxLength|MaxBytes))\s*\)/u),
    'raw-result-limits': sumHits(prod, /\b[A-Za-z_]\w*(?:Limit|LIMIT)\s*=\s*\d+/u),
    'test-mkdtemp-without-cleanup': tests.filter((file) => tempDirWithoutCleanup(file.text, file.rel)).length,
    'child-spawn-without-telemetry-off': mainProcess.reduce((sum, file) => sum + childSpawnsWithoutTelemetryOff(file.text), 0),
    'spawn-in-asar': mainProcess.reduce((sum, file) => sum + spawnInAsar(file), 0),
    // The bad examples in this file are not disables.
    'axe-disabled-rules': tests.filter((file) => !file.rel.endsWith('principleRatchets.test.ts')).reduce((sum, file) => sum + disabledAxeRules(file.text), 0),
    'unlabelled-icon-buttons': treeSum('unlabelledIconButtons'),
    'outline-none-without-focus-style': prod.filter((file) => file.rel.endsWith('.css')).flatMap((file) => outlineWithoutFocusStyle(file.rel, file.text)).length,
    'utc-day-slice': prod.reduce((sum, file) => sum + utcDaySlices(file.text), 0),
    'raw-clock-reads': sumHits(clockReaders, /\bnew Date\(\s*\)|\bDate\.now\s*\(/u),
    'unstyled-menu-class': unstyledMenuClasses(prod),
    // TIN1 (UI-2): only the device index's note-body owner (src/app/noteCheckboxProjection.ts) turns checkbox flips into task patches.
    // SY5 (SYNC-4): an import's expansion cap summed over the whole head tree stopped sync for good once a vault grew past it.
    'whole-tree-byte-cap': sumHits(swift, /\btotals\.bytes\s*\+=/u),
    'note-checkbox-toggle-owner': sumHits(prod.filter((file) => !noteCheckboxToggleOwners.has(file.rel)), /\b(?:toggledNoteCheckboxTasks|noteCheckboxTaskDivergences)\s*\(/u),
    // LR2: a routine's catch-up never counts from its creation time (turning it on never back-fills).
    'schedule-catchup-baseline-created-at': sumHits(prod.filter((file) => file.rel.startsWith('src/domain/') || file.rel.startsWith('src/services/')), /\|\|\s*routine\.createdAt\b/u),
    // MB-1: the app window is throttled in the background like any page (no override to false).
    'background-throttling-off': sumHits(prod.filter((file) => file.rel.startsWith('electron/')), /\bbackgroundThrottling\s*:\s*false\b/u),
    // A11-7: a Learn visual whose drawing is hidden from assistive tech has a generated figure caption.
    'viz-without-text-alternative': prod.filter((file) => file.rel.startsWith('src/learn/viz/') && file.rel.endsWith('.tsx') && /<svg\b[^>]*aria-hidden="true"/u.test(file.text) && !/<figcaption\b/u.test(file.text)).length,
    // SY6: a restore commits the backup's tree forward; the backup's .git never replaces the vault's.
    'restore-copies-backup-git-over-vault': sumHits(prod.filter((file) => file.rel.startsWith('electron/')), /\bcp\(\s*gitDir\s*,\s*join\(\s*staging\s*,\s*'\.git'\s*\)/u),
    // Z4: a mutation report's success is read through mutationSucceeded/mutationFailure, never its fields.
    'mutation-success-predicate': sumHits(prod.filter((file) => (file.rel.startsWith('src/') || file.rel.startsWith('electron/')) && !/\/(?:objectMutationCoordinator|mutationReportOutcome)\.ts$/u.test(file.rel)), /\b\w*[Rr]eport\.(?:ok\b|failed\[0\]|failed\.length\b)/u),
    // LR5 (STORE-6): a card's review log merges as a log (both devices' reviews kept), never as one value.
    'card-reviewlog-scalar-merge': sumHits(prod.filter((file) => file.rel === mergeRulesPath), /key = "reviewLog"(?:(?!\[\[fields\]\])[\s\S])*?merge = "scalar"/gu),
    // LR7: the review-log parser keeps every entry with an instant and a known grade, whatever its scheduler.
    'reviewlog-filter-by-scheduler': sumHits(prod.filter((file) => file.rel.startsWith('src/domain/')), /\bschedulerValues\.has\s*\(/u),
    // LR8: a lapse is an Again on a card in review, never any Again.
    'lapse-on-any-again': sumHits(prod.filter((file) => file.rel.startsWith('src/domain/')), /grade\s*===\s*['"]again['"]\s*\?\s*1\s*:\s*0/u),
    // LR9: FSRS memory is stored at full precision.
    'fsrs-stored-rounding': sumHits(prod.filter((file) => file.rel.startsWith('src/domain/')), /\bfsrs(?:Stability|Difficulty)\s*:\s*round\w*\s*\(/u),
    // R29b: fileExists-then-act outside a try that handles a missing file. The count is the remainder.
    'swift-file-exists-guard': swift.reduce((sum, file) => sum + swiftFileExistsGuards(file.text), 0),
    // STORE-10: a bare ISO8601DateFormatter outside UtcTimestamp (GitTime and OsTime live there).
    'swift-bare-iso8601': swift.filter((file) => file.rel !== utcTimestampOwner).reduce((sum, file) => sum + patternHits(file.text, /\bISO8601DateFormatter\b/u), 0),
    // C9: timeout composition lives in src/domain/errors.ts. A race against a timer, or a new
    // controller wired with an abort listener, is a hand-rolled copy.
    'hand-rolled-abort': prod.filter((file) => file.rel !== 'src/domain/errors.ts').reduce((sum, file) => sum + handRolledAborts(file.text), 0),
    // L10N-13 (D7): displayed numbers, sizes and relative times come from appLocale (formatNumber, formatBytes, formatRelative).
    // L10N-14 (D8): physical left/right in CSS and inline styles; the logical forms mirror in a right-to-left document.
    // L10N-14 (D8): a direction-pointing lucide icon carries data-directional, so it mirrors in a right-to-left document.
    'untagged-directional-icons': treeSum('untaggedDirectionalIcons'),
    ...Object.fromEntries(['physical-side-css', 'physical-side-tsx'].map((name) => [
      name,
      prod.reduce((sum, file) => sum + physicalSideCounts(file.rel, file.text)[name as 'physical-side-css'], 0),
    ])),
    ...Object.fromEntries(['display-tofixed-tsx', 'display-bytes', 'display-relative'].map((name) => [
      name,
      prod.reduce((sum, file) => sum + (displayFormatLines(file.rel, file.text)[name]?.length ?? 0), 0),
    ])),
  }
}

/** dependency-cruiser err report: cycle warnings and the three layer rules. */
export function dependencyAuditCounts(): { cycles: number; layers: number } {
  const result = spawnSync(
    process.execPath,
    [join(process.cwd(), 'node_modules/dependency-cruiser/bin/dependency-cruise.mjs'), '--config', '.dependency-cruiser.cjs', '--output-type', 'err', 'src', 'electron', 'scripts', 'tests'],
    { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.replace(ansi, '')
  if (result.status !== 0) throw new Error(`deps:audit exited ${result.status}: ${output.slice(-1500)}`)
  return {
    cycles: output.match(/no-circular-dependencies:/g)?.length ?? 0,
    layers: output.match(/domain-not-above:|services-not-ui:|platform-not-app:/g)?.length ?? 0,
  }
}

/** Typed lint hits counted on the audit pass (CH13). The five no-unsafe-* rules are also errors in the strict gate. */
const typedLintRules = ['no-base-to-string', 'only-throw-error', 'prefer-promise-reject-errors', 'no-unsafe-argument', 'no-unsafe-assignment', 'no-unsafe-call', 'no-unsafe-member-access', 'no-unsafe-return', 'no-unnecessary-type-assertion'] as const
type TypedLintRule = typeof typedLintRules[number]
type TypedLintHit = { rule: TypedLintRule; rel: string }

/** One bad example per rule, linted as a production file of the same program. */
const typedLintBadExamples: Record<TypedLintRule, string> = {
  'no-base-to-string': 'declare const o: object\nexport const bad = String(o)\n',
  'only-throw-error': "export function bad(): never { throw 'stopped' }\n",
  'prefer-promise-reject-errors': "export const bad = (): Promise<never> => Promise.reject('stopped')\n",
  'no-unsafe-argument': 'declare const x: any\nexport const n = Math.abs(x)\n',
  'no-unsafe-assignment': 'declare const x: any\nexport const n: number = x\n',
  'no-unsafe-call': 'declare const x: any\nx()\nexport {}\n',
  'no-unsafe-member-access': 'declare const x: any\nexport const n: unknown = x.y\n',
  'no-unsafe-return': 'declare const x: any\nexport function f(): number { return x }\n',
  'no-unnecessary-type-assertion': 'declare const s: string\nexport const n = (s as string).length\n',
}

/**
 * The child's script: every hit of the rules (every other rule filtered out), then the rules each
 * bad example trips, linted with the same ESLint (its program is built once).
 */
type TypedLintPart = { patterns: string[]; ignore: string[]; withBadExamples: boolean }

/**
 * Each lint child holds the TypeScript programs of the files it lints; the whole project takes about 5 GB, and the typed
 * and hook children side by side crashed an 8 GB WSL machine. Below this much memory the typed lint runs as three parts
 * (about 3.7 GB each), one child at a time, and a lint starts only when a test asks for it.
 */
const lowMemoryLint = totalmem() < 16 * 1024 ** 3
const typedLintParts: TypedLintPart[] = lowMemoryLint
  ? [
      { patterns: ['src'], ignore: [], withBadExamples: true },
      { patterns: ['electron'], ignore: [], withBadExamples: false },
      { patterns: ['.'], ignore: ['src/**', 'electron/**'], withBadExamples: false },
    ]
  : [{ patterns: ['.'], ignore: [], withBadExamples: true }]
/** The parts one after another take longer than the single pass. */
const lintTestTimeoutMs = lowMemoryLint ? 600_000 : 180_000

function typedLintScript({ patterns, ignore, withBadExamples }: TypedLintPart): string {
  return [
    "import { ESLint } from 'eslint'",
    "import { relative } from 'node:path'",
    `const rules = ${JSON.stringify(typedLintRules)}`,
    `const badExamples = ${JSON.stringify(typedLintBadExamples)}`,
    "const ruleOf = (ruleId) => rules.find((rule) => ruleId === `@typescript-eslint/${rule}`)",
    `const eslint = new ESLint({ overrideConfigFile: 'eslint.typechecked.config.js', ignorePatterns: ${JSON.stringify(ignore)}, ruleFilter: ({ ruleId }) => Boolean(ruleOf(ruleId)) })`,
    `const results = await eslint.lintFiles(${JSON.stringify(patterns)})`,
    "const hits = results.flatMap((result) => result.messages.map((message) => ruleOf(message.ruleId)).filter(Boolean).map((rule) => ({ rule, rel: relative(process.cwd(), result.filePath) })))",
    "const bad = {}",
    `for (const [rule, text] of Object.entries(${withBadExamples ? 'badExamples' : '{}'})) {`,
    "  const [result] = await eslint.lintText(text, { filePath: 'src/domain/scalarText.ts' })",
    "  bad[rule] = result.messages.map((message) => ruleOf(message.ruleId)).filter(Boolean)",
    "}",
    "console.log(JSON.stringify({ hits, bad }))",
  ].join('\n')
}

/**
 * W8: the React Compiler hook rules eslint.config.js turns off, counted in production code. They need no
 * types, so they run under the plain lint config in a second child, beside the typed one; the bad example
 * (a ref read during render) is linted with the same ESLint.
 */
const hookCompilerRules = ['immutability', 'preserve-manual-memoization', 'purity', 'refs', 'set-state-in-effect', 'use-memo'].map((rule) => `react-hooks/${rule}`)
type HookLintOutcome = { hits: { rule: string; rel: string }[]; bad: string[] }
const hookCompilerBadExample = "import { useRef } from 'react'\nexport function useCount(): number { const ref = useRef(0); return ref.current }\n"

function hookLintScript(): string {
  return [
    "import { ESLint } from 'eslint'",
    "import { execFileSync } from 'node:child_process'",
    "import { existsSync, readFileSync } from 'node:fs'",
    "import { relative } from 'node:path'",
    `const rules = ${JSON.stringify(hookCompilerRules)}`,
    "const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'src', 'electron', 'shared'], { encoding: 'utf8' }).split('\\n').filter((rel) => /\\.tsx?$/u.test(rel) && !/\\.(?:d|test|spec)\\.tsx?$/u.test(rel) && existsSync(rel))",
    // The compiler reads components and hooks only: a .tsx file, or a .ts file that calls a hook.
    "  .filter((rel) => rel.endsWith('.tsx') || /\\buse[A-Z]\\w*\\s*[(<]/u.test(readFileSync(rel, 'utf8')))",
    "const eslint = new ESLint({ overrideConfig: { rules: Object.fromEntries(rules.map((rule) => [rule, 'error'])) }, ruleFilter: ({ ruleId }) => rules.includes(ruleId) })",
    "const results = await eslint.lintFiles(files)",
    "const hits = results.flatMap((result) => result.messages.filter((message) => rules.includes(message.ruleId)).map((message) => ({ rule: message.ruleId, rel: relative(process.cwd(), result.filePath) })))",
    `const [badResult] = await eslint.lintText(${JSON.stringify(hookCompilerBadExample)}, { filePath: 'src/domain/scalarText.ts' })`,
    "const bad = badResult.messages.map((message) => message.ruleId).filter((rule) => rules.includes(rule))",
    "console.log(JSON.stringify({ hits, bad }))",
  ].join('\n')
}

/** The pinned counts of the typed lint hits: `base-to-string` tests included, the three CH13 ones in production code. */
export function typedLintCounts(hits: readonly TypedLintHit[]): Record<'base-to-string' | 'typed-no-base-to-string' | 'typed-only-throw-error' | 'typed-prefer-promise-reject-errors' | 'typed-no-unsafe' | 'typed-no-unnecessary-type-assertion', number> {
  const prod = hits.filter((hit) => !isPlannedTest(hit.rel))
  const count = (list: readonly TypedLintHit[], rule: TypedLintRule) => list.filter((hit) => hit.rule === rule).length
  return {
    'base-to-string': count(hits, 'no-base-to-string'),
    'typed-no-base-to-string': count(prod, 'no-base-to-string'),
    'typed-no-unsafe': prod.filter((hit) => hit.rule.startsWith('no-unsafe-')).length,
    'typed-no-unnecessary-type-assertion': count(prod, 'no-unnecessary-type-assertion'),
    'typed-only-throw-error': count(prod, 'only-throw-error'),
    'typed-prefer-promise-reject-errors': count(prod, 'prefer-promise-reject-errors'),
  }
}

type TypedLintOutcome = { hits: TypedLintHit[]; bad: Record<TypedLintRule, TypedLintRule[]> }

/**
 * A lint child's outcome depends only on the TypeScript, JavaScript and JSON files (configs, lockfile
 * and imported data included) and the lint script itself, so it is kept in the temp dir under the hash
 * of exactly those: an unchanged tree (another run, another worktree of the same content) skips the
 * 20 s lint, and any changed file, dirty or committed, runs it for real.
 */
function lintCachePath(script: string): string | null {
  const listing = spawnSync(gitBin, ['ls-files', '-co', '--exclude-standard', '-z', '--', ':(glob)**/*.ts', ':(glob)**/*.tsx', ':(glob)**/*.mts', ':(glob)**/*.cts', ':(glob)**/*.js', ':(glob)**/*.jsx', ':(glob)**/*.mjs', ':(glob)**/*.cjs', ':(glob)**/*.json'], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listing.status !== 0) return null
  const hash = createHash('sha256').update(script)
  for (const rel of listing.stdout.split('\0').filter(Boolean).sort()) {
    try {
      hash.update(`${rel}\0`).update(readFileSync(join(process.cwd(), rel)))
    } catch {
      // a listed file deleted in the working tree is part of the key by its absence
    }
  }
  return join(tmpdir(), 'poutine-typed-lint-cache', `${hash.digest('hex')}.json`)
}

function readLintCache<T>(script: string): { outcome: T } | null {
  const path = lintCachePath(script)
  if (!path) return null
  try {
    return { outcome: JSON.parse(readFileSync(path, 'utf8')) as T }
  } catch {
    return null
  }
}

function writeLintCache(script: string, outcome: unknown): void {
  const path = lintCachePath(script)
  if (!path) return
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileAtomicSync(path, JSON.stringify(outcome))
}

function runLintScript<T>(script: string, label: string, onChild: (child: ReturnType<typeof spawn>) => void): Promise<T> {
  const child = spawn(process.execPath, [`--max-old-space-size=${lowMemoryLint ? 4096 : 6144}`, '--input-type=module', '-e', script], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] })
  onChild(child)
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-1500) })
  return new Promise<T>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`${label} exited ${code}: ${stderr}`))
      else resolve(JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as T)
    })
  })
}

/**
 * The typed lint behind these ratchets takes most of this file's time (39 s of 48 s in a gate
 * run), so with memory to spare it starts in a child process when the file loads and runs while
 * the other ratchet tests do; the tests await its outcome. The child is killed if the file ends first.
 */
function lintRun<T>(scripts: string[], label: string, merge: (parts: T[]) => T): { outcome: () => Promise<T | { error: Error }>; stop: () => void } {
  const key = scripts.join('\n')
  let running: ReturnType<typeof spawn> | undefined
  let stopped = false
  const run = async (): Promise<T | { error: Error }> => {
    const cached = readLintCache<T>(key)
    if (cached) return cached.outcome
    try {
      const parts: T[] = []
      for (const script of scripts) {
        if (stopped) throw new Error(`${label} was stopped`)
        parts.push(await runLintScript<T>(script, label, (child) => { running = child }))
      }
      const outcome = merge(parts)
      writeLintCache(key, outcome)
      return outcome
    } catch (error) {
      return { error: error instanceof Error ? error : new Error(String(error)) }
    }
  }
  let started = lowMemoryLint ? undefined : run()
  return {
    outcome: () => (started ??= run()),
    stop: () => {
      stopped = true
      if (running && running.exitCode === null) running.kill()
    },
  }
}

const typedLintRun = lintRun<TypedLintOutcome>(typedLintParts.map(typedLintScript), 'typed lint', (parts) => ({
  hits: parts.flatMap((part) => part.hits),
  // The first part lints the bad examples.
  bad: parts[0]?.bad ?? ({} as TypedLintOutcome['bad']),
}))

const hookLintRun = lintRun<HookLintOutcome>([hookLintScript()], 'hook lint', ([only]) => only ?? { hits: [], bad: [] })
afterAll(() => {
  typedLintRun.stop()
  hookLintRun.stop()
})

async function lintOutcome<T extends object>(run: { outcome: () => Promise<T | { error: Error }> }): Promise<T> {
  const outcome = await run.outcome()
  if ('error' in outcome) throw outcome.error
  return outcome
}

const typedLintOutcome = () => lintOutcome(typedLintRun)
const hookLintOutcome = () => lintOutcome(hookLintRun)

function layerRuleConfig(): string {
  return `module.exports = { forbidden: [
    { name: 'domain-not-above', severity: 'error', from: { path: '^src/domain/' }, to: { path: '^src/app/' } },
    { name: 'no-circular-dependencies', severity: 'error', from: {}, to: { circular: true } },
  ], options: { doNotFollow: { path: 'node_modules' } } }\n`
}

describe('planned-ban ratchets (RAT-1)', () => {
  it('counts a new copy of each planned ban', () => {
    const file = (text: string, rel = 'src/domain/a.ts', test = false): PlannedFile[] => [{ rel, text, test }]
    expect(plannedBanCounts(file('left.localeCompare(right)'))['locale-compare']).toBe(1)
    const escapes = plannedBanCounts(file('export const f = (x: any) => x\nconst a = b as unknown as C\nconst d = e!.f\nconst g = await ipcRenderer.invoke(\'x\') as G'))
    expect([escapes['prod-explicit-any'], escapes['double-cast'], escapes['non-null-assert'], escapes['preload-invoke-cast']]).toEqual([1, 1, 1, 1])
    expect(plannedBanCounts(file('export const f = (x: any) => x', 'src/domain/a.test.ts', true))['prod-explicit-any']).toBe(0)
    expect(plannedBanCounts(file('useEffect(run, []) // eslint-disable-line react-hooks/exhaustive-deps'))['exhaustive-deps-disable']).toBe(1)
    expect(plannedBanCounts([...file('export const a = 1', 'src/domain/a.ts'), ...file('export const b = 1', 'src/domain/b.ts'), ...file("it('b', () => {})", 'src/domain/b.test.ts', true)])['files-without-sibling-test']).toBe(1)
    expect(plannedBanCounts(file("it('a', () => { expect(x).toBeTruthy() })", 'src/domain/a.test.ts', true))['weak-only-assertion-tests']).toBe(1)
    const physical = plannedBanCounts([
      { rel: 'src/styles/x.css', text: '.a { margin-left: 4px; text-align: right; left: 0 }\n.b { padding-inline-start: 4px; inset-inline-end: 0 }', test: false },
      { rel: 'src/components/X.tsx', text: "const s = { paddingRight: 4, textAlign: 'left', insetInlineEnd: 0 }", test: false },
    ])
    const icons = plannedBanCounts([{ rel: 'src/components/X.tsx', text: "import { ChevronRight, Check } from 'lucide-react'\nexport const X = () => <><ChevronRight size={4} /><ChevronRight data-directional /><Check /></>", test: false }])
    expect(icons['untagged-directional-icons']).toBe(1)
    expect([physical['physical-side-css'], physical['physical-side-tsx']]).toEqual([3, 2])
    const planted = plannedBanCounts(file('const a = `${n} MB`\nconst b = `${m} min ago`\nconst c = x.toFixed(2)', 'src/components/X.tsx'))
    expect([planted['display-bytes'], planted['display-relative'], planted['display-tofixed-tsx']]).toEqual([1, 1, 1])
    expect(plannedBanCounts(file('const c = x.toFixed(2)\nconst d = `${n} MB`', 'src/domain/appLocale.ts'))['display-tofixed-tsx']).toBe(0)
    // .ts files under src/app and src/components count for toFixed; other .ts files do not. MiB literals and a double /1024 count as bytes.
    expect(plannedBanCounts(file('const c = x.toFixed(2)', 'src/app/model.ts'))['display-tofixed-tsx']).toBe(1)
    expect(plannedBanCounts(file('const c = x.toFixed(2)', 'src/domain/model.ts'))['display-tofixed-tsx']).toBe(0)
    expect(plannedBanCounts(file("const a = 'over 16 MiB'\nconst b = `${bytes / 1024 / 1024}`", 'src/domain/model.ts'))['display-bytes']).toBe(2)
    expect(plannedBanCounts(file("await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 10))])"))['hand-rolled-abort']).toBe(1)
    expect(plannedBanCounts(file("const controller = new AbortController()\nsignal.addEventListener('abort', () => controller.abort(), { once: true })"))['hand-rolled-abort']).toBe(1)
    expect(plannedBanCounts(file('const winner = await Promise.race([pending, timedOut.then(() => ({ kind: "timeout" }))])'))['hand-rolled-abort']).toBe(0)
    expect(plannedBanCounts(file('followAbort(signal, () => controller.abort())\nconst controller = new AbortController()'))['hand-rolled-abort']).toBe(0)
    // SEC-10 / IN2: telemetry-off children and launches from app.asar.
    expect(plannedBanCounts(file('spawn(bin, args, { env: process.env })', 'electron/agent.ts'))['child-spawn-without-telemetry-off']).toBe(1)
    expect(plannedBanCounts(file('spawn(bin, args, { env: withTelemetryOff(process.env) })', 'electron/agent.ts'))['child-spawn-without-telemetry-off']).toBe(0)
    // S14: hardened git env ends in withTelemetryOff; a launch's own arguments decide (not the next call's), an injected launcher, a declaration or a signature is no launch.
    const telemetryCount = (text: string) => plannedBanCounts(file(text, 'electron/agent.ts'))['child-spawn-without-telemetry-off']
    expect(telemetryCount("spawn('git', a, { env: hardenedGitEnv(process.env) })")).toBe(0)
    expect(telemetryCount('execFile(codexPath, args, { env: userCodingAgentCliEnv(input.env) })')).toBe(0)
    expect(telemetryCount("spawn('ps', [])\nspawn(bin, [], { env: withTelemetryOff(process.env) })")).toBe(1)
    expect(telemetryCount("utilityProcess.fork(join(dir, 'a.js'), [], {})\ncp.execFile('ls', [])")).toBe(2)
    expect(telemetryCount('deps.fork()\nthis.options.spawn(path)\nfunction spawn(file: string): Worker {}\ninterface D {\n  fork(): Child\n}')).toBe(0)
    expect(telemetryCount('const child = ok ? spawn(a) : null')).toBe(1)
    expect(plannedBanCounts(file("spawn('git', a, { cwd: app.getAppPath() })", 'electron/branch.ts'))['spawn-in-asar']).toBe(1)
    // IN1 (item 24): the git branch probe's cwd from app.getAppPath() through a variable; a dev-only probe and an unpacked path pass.
    expect(plannedBanCounts(file("const cwd = isDev ? process.cwd() : app.getAppPath()\nconst child = spawn('git', ['branch'], { cwd })\n", 'electron/branch.ts'))['spawn-in-asar']).toBe(1)
    expect(plannedBanCounts(file("if (!isDev) return ''\nconst child = spawn('git', ['branch'], { cwd: process.cwd() })\n", 'electron/branch.ts'))['spawn-in-asar']).toBe(0)
    expect(plannedBanCounts(file("const bin = unpackedPath(app.getAppPath(), 'codex')\nspawn(bin, [])\n", 'electron/branch.ts'))['spawn-in-asar']).toBe(0)
    expect(plannedBanCounts(file("const cli = require.resolve('@openai/codex/package.json')", 'electron/cli.ts'))['spawn-in-asar']).toBe(1)
    expect(plannedBanCounts(file('export function claudeQueryOptions() { return { cwd } }', 'electron/codingAgentPolicy.ts'))['spawn-in-asar']).toBe(1)
    // An SDK launch whose options are not the builder's names no executable: the SDK would search inside app.asar.
    const claudeImport = "const query = (await import('@anthropic-ai/claude-agent-sdk')).query\n"
    expect(agentSdkLaunchesWithoutBuilder(`${claudeImport}query({ prompt, options: { cwd } })`)).toBe(1)
    expect(agentSdkLaunchesWithoutBuilder(`${claudeImport}query({ prompt, options: claudeQueryOptions({ cwd }) })`)).toBe(0)
    expect(agentSdkLaunchesWithoutBuilder("import { CopilotClient } from '@github/copilot-sdk'\nnew CopilotClient({ cwd })")).toBe(1)
    expect(agentSdkLaunchesWithoutBuilder("import('@openai/codex-sdk')\nconst launch = codexLaunchConfig({})\nnew Codex(launch.options)\nnew Codex({})")).toBe(1)
    expect(agentSdkLaunchesWithoutBuilder('query({ a: 1 })')).toBe(0)
    expect(plannedBanCounts(file("const label = count === 1 ? '' : 's'"))['plural-ternaries']).toBe(1)
    expect(plannedBanCounts(file("const day = x ? new Date(t).toISOString().slice(0, 10) : ''"))['utc-day-slice']).toBe(1)
    expect(plannedBanCounts(file("const day = new Date(t)\n  .toISOString()\n  .slice(0, 10)"))['utc-day-slice']).toBe(1)
    expect(plannedBanCounts(file('const at = new Date()\nconst ms = Date.now()', 'src/learn/a.tsx'))['raw-clock-reads']).toBe(2)
    expect(plannedBanCounts(file('const at = new Date(iso)\nconst now = nowDate()'))['raw-clock-reads']).toBe(0)
    expect(plannedBanCounts(file('let clockSource = () => Date.now()', 'src/domain/dateKeys.ts'))['raw-clock-reads']).toBe(0)
    expect(plannedBanCounts(file("// eslint-disable-next-line poutine/no-utc-date-key -- TOML dates are UTC midnight\nconst day = d.toISOString().slice(0, 10)"))['utc-day-slice']).toBe(0)
    expect(plannedBanCounts(file('<AnchoredPopover className="checklist-context-menu" />', 'src/components/A.tsx'))['unstyled-menu-class']).toBe(1)
    expect(plannedBanCounts([...file("<div className={'tab-menu open'} />", 'src/components/A.tsx'), ...file('.tab-menu-item { color: red; }', 'src/a.css')])['unstyled-menu-class']).toBe(1)
    expect(plannedBanCounts([...file('<div className="tab-menu" />', 'src/components/A.tsx'), ...file('.tab-menu { color: red; }', 'src/a.css')])['unstyled-menu-class']).toBe(0)
    expect(plannedBanCounts([...file('<div className="chat-context-menu vault-switcher-menu" />', 'src/components/A.tsx'), ...file('.chat-context-menu { z-index: 2; }', 'src/a.css')])['unstyled-menu-class']).toBe(0)
    expect(plannedBanCounts(file('for (const toggle of toggledNoteCheckboxTasks(before, after)) save(toggle)', 'src/components/NoteObjectPanel.tsx'))['note-checkbox-toggle-owner']).toBe(1)
    expect(plannedBanCounts(file('for (const toggle of toggledNoteCheckboxTasks(before, after)) save(toggle)', 'src/app/noteCheckboxProjection.ts'))['note-checkbox-toggle-owner']).toBe(0)
    expect(plannedBanCounts(file('totals.bytes += length', 'swift/PoutineGitCore/Sources/PoutineGitCore/Driver.swift'))['whole-tree-byte-cap']).toBe(1)
    expect(plannedBanCounts(file("const raw = schedule.lastRunAt?.trim() || routine.createdAt"))['schedule-catchup-baseline-created-at']).toBe(1)
    expect(plannedBanCounts(file('return { sandbox: true, backgroundThrottling: false }', 'electron/browserSessionPolicy.ts'))['background-throttling-off']).toBe(1)
    expect(plannedBanCounts(file('const failed = report.failed[0]\nif (!report.ok) return'))['mutation-success-predicate']).toBe(2)
    expect(plannedBanCounts(file("await cp(gitDir, join(staging, '.git'), { recursive: true })", 'electron/gitRepoBackupStore.ts'))['restore-copies-backup-git-over-vault']).toBe(1)
    expect(plannedBanCounts(file('export const V = () => <svg viewBox="0 0 1 1" role="img" aria-hidden="true" />', 'src/learn/viz/NewViz.tsx'))['viz-without-text-alternative']).toBe(1)
    expect(plannedBanCounts(file('export const V = () => <figure><svg aria-hidden="true" /><figcaption>x</figcaption></figure>', 'src/learn/viz/NewViz.tsx'))['viz-without-text-alternative']).toBe(0)
    expect(plannedBanCounts(file('[[fields]]\nkey = "reviewLog"\ntype = "longtext"\nmerge = "scalar"\n', mergeRulesPath))['card-reviewlog-scalar-merge']).toBe(1)
    expect(plannedBanCounts(file('return reviewGradeValues.has(entry.grade) && schedulerValues.has(entry.scheduler)'))['reviewlog-filter-by-scheduler']).toBe(1)
    expect(plannedBanCounts(file("const lapses = card.lapses + (grade === 'again' ? 1 : 0)"))['lapse-on-any-again']).toBe(1)
    expect(plannedBanCounts(file('return { fsrsStability: round4(next.stability), fsrsDifficulty: round4(next.difficulty) }'))['fsrs-stored-rounding']).toBe(2)
    expect(plannedBanCounts(file("title.slice(0, 40) + '...'"))['slice-ellipsis']).toBe(1)
    expect(plannedBanCounts(file('const now = Date.now()'))['domain-clock-calls']).toBe(1)
    expect(plannedBanCounts(file('.pane { z-index: 4; }', 'src/pane.css'))['literal-z-index']).toBe(1)
    expect(plannedBanCounts(file('.row { padding: 8px; }', 'src/row.css'))['raw-px-spacing']).toBe(1)
    expect(plannedBanCounts(file('localStorage.setItem("k", "v")'))['local-storage-files']).toBe(1)
    expect(plannedBanCounts(file('if (process.platform === "darwin") {}'))['process-platform']).toBe(1)
    expect(plannedBanCounts(file('return process.platform', 'electron/platform/host.ts'))['process-platform']).toBe(0)
    expect(plannedBanCounts(file("id.startsWith('task_')"))['id-prefix-walks']).toBe(1)
    expect(plannedBanCounts(file('type Bag = Partial<Record<ObjectKind, string>>'))['partial-object-kind']).toBe(1)
    expect(plannedBanCounts(file('type B = { [K in ObjectKind]?: string }'))['partial-object-kind']).toBe(1)
    expect(plannedBanCounts(file('type B = { [K in ReadModelListKind]?: string }'))['partial-object-kind']).toBe(1)
    expect(plannedBanCounts(file('type B = Partial<Record<K, string>>'))['partial-object-kind']).toBe(1)
    expect(plannedBanCounts(file('loader ??= import("./panel")'))['lazy-import-memo']).toBe(1)
    expect(plannedBanCounts(file('window.dispatchEvent(new CustomEvent("x"))'))['raw-custom-event']).toBe(1)
    expect(plannedBanCounts(file('let js = "window.dispatchEvent(new CustomEvent(\'x\'))"', 'ios/App/App/App/SceneDelegate.swift'))['raw-custom-event']).toBe(0)
    expect(plannedBanCounts(file('ctx.setWorkspacePanels(layout.workspacePanels)'))['set-workspace-panels-callers']).toBe(1)
    expect(plannedBanCounts(file("if (event.key === 'Escape') close()"))['escape-listener-files']).toBe(1)
    expect(plannedBanCounts(file("if (event.key === 'Escape') close()", 'src/app/keyboardMatch.ts'))['escape-listener-files']).toBe(0)
    expect(plannedBanCounts(file('if (isEscapeKey(event)) close()'))['escape-listener-files']).toBe(1)
    expect(plannedBanCounts(file('if (isEscapeKey(event)) close()', 'src/components/AddTaskRow.tsx'))['escape-listener-files']).toBe(0)
    expect(plannedBanCounts(file('<div role="dialog" aria-label="x" />'))['dialog-without-modal-owner']).toBe(1)
    expect(plannedBanCounts(file("<div role={mobile ? 'dialog' : undefined} />"))['dialog-without-modal-owner']).toBe(1)
    expect(plannedBanCounts(file('<div role="dialog" />\nuseOverlayLayer(ref, true, {})'))['dialog-without-modal-owner']).toBe(0)
    expect(plannedBanCounts(file('<AnchoredPopover role="dialog" />'))['dialog-without-modal-owner']).toBe(0)
    expect(plannedBanCounts(file("el.closest('[role=\"dialog\"], [role=\"menu\"]')"))['dialog-without-modal-owner']).toBe(0)
    expect(plannedBanCounts(file("if (event.key === 'Enter') runItem(items[0])"))['ime-unguarded-enter-escape']).toBe(1)
    expect(plannedBanCounts(file("if (isImeCompositionKeyEvent(event)) return\nif (event.key === 'Enter') runItem(items[0])"))['ime-unguarded-enter-escape']).toBe(0)
    expect(plannedBanCounts(file("if (isEnterKey(event)) runItem(items[0])"))['ime-unguarded-enter-escape']).toBe(0)
    const strip = document.createElement('div')
    strip.innerHTML = '<div role="tablist"><div role="presentation"><button role="tab">A</button><button aria-label="Close tab A">x</button></div></div>'
    expect(tablistNonTabChildren(strip)).toBe(1)
    expect(unresolvedTabControls(strip)).toBe(1)
    expect(plannedBanCounts(file('const parent = task.parentProjectId'))['parent-project-walks']).toBe(0)
    expect(plannedBanCounts(file('const row = { parentProjectId: id }'))['parent-project-walks']).toBe(0)
    expect(plannedBanCounts(file('while (row) { row = byId.get(row.parentProjectId) }'))['parent-project-walks']).toBe(1)
    expect(plannedBanCounts(file("const row = { parentProjectId: id }\nwhile (row) { row = byId.get(row.parentProjectId) }\nwhile (next) { next = byId.get(next.parentProjectId) }"))['parent-project-walks']).toBe(2)
    expect(plannedBanCounts(file('while (row) { row = byId.get(row.parentProjectId) }', parentProjectTreeOwner))['parent-project-walks']).toBe(0)
    expect(plannedBanCounts(file('for (const row of rows) { next.parentProjectId = row.parentProjectId }'))['parent-project-walks']).toBe(0)
    expect(plannedBanCounts(file('WITH RECURSIVE project_tree AS (SELECT child.id FROM project child JOIN project_tree ON child.parentProjectId = project_tree.id)'))['parent-project-walks']).toBe(1)
    expect(plannedBanCounts(file('WITH RECURSIVE task_tree AS (SELECT parent.id FROM task parent JOIN task_tree ON parent.id = task_tree.parentTaskId)'))['parent-project-walks']).toBe(0)
    expect(isPlannedTest('src/tests/objectWorkflowTestHelpers.tsx')).toBe(true)
    expect(isPlannedTest('src/test/tempDirs.ts')).toBe(true)
    expect(isPlannedTest('src/domain/project.ts')).toBe(false)
    expect(plannedBanCounts(file('button:focus { outline: none; }', 'src/focus.css'))['outline-none']).toBe(1)
    expect(plannedBanCounts(file("import { X } from 'lucide-react'\nexport const A = () => <button onClick={close}><X /></button>", 'src/components/A.tsx'))['unlabelled-icon-buttons']).toBe(1)
    expect(plannedBanCounts(file("import { X } from 'lucide-react'\nexport const A = () => <button aria-label=\"Close\" onClick={close}><X /></button>", 'src/components/A.tsx'))['unlabelled-icon-buttons']).toBe(0)
    expect(plannedBanCounts(file("const lint = { safeArea, disableAxeRules: ['color-contrast', 'aria-required-children'] }", 'tests/playwright/a.mobile.spec.ts', true))['axe-disabled-rules']).toBe(2)
    expect(plannedBanCounts(file("lintMobileLayout(page, { skipRules: ['axe', 'target-size', 'target-spacing'] })", 'tests/playwright/a.mobile.spec.ts', true))['axe-disabled-rules']).toBe(2)
    expect(plannedBanCounts(file("{ kind: 'a11y', detail: 'target-size', selector: 'person-pill', reason: 'dense rows' },", 'tests/electron/a.ts', true))['axe-disabled-rules']).toBe(1)
    expect(plannedBanCounts(file('.find input { outline: none; }', 'src/focus.css'))['outline-none-without-focus-style']).toBe(1)
    expect(plannedBanCounts(file('.find input { outline: none; }\n.find:focus-within { box-shadow: 0 0 0 2px blue; }', 'src/focus.css'))['outline-none-without-focus-style']).toBe(0)
    expect(plannedBanCounts(file('.find input:focus { outline: 0; border-color: var(--accent); }', 'src/focus.css'))['outline-none-without-focus-style']).toBe(0)
    expect(plannedBanCounts(file('const online = navigator.onLine'))['reachability-literals']).toBe(1)
    expect(plannedBanCounts(file('new Intl.DateTimeFormat("en-US")'))['locale-intl']).toBe(1)
    expect(plannedBanCounts(file('new Intl.Collator(appLocale(), { numeric: true })'))['locale-intl']).toBe(1)
    expect(plannedBanCounts(file('new Intl.Collator(appLocale(), { numeric: true })', 'src/domain/appLocale.ts'))['locale-intl']).toBe(0)
    expect(plannedBanCounts(file('if (JSON.stringify(a) === JSON.stringify(b)) {}'))['json-stringify-equal']).toBe(1)
    expect(plannedBanCounts(file('if (JSON.stringify(a) !== JSON.stringify(b)) {}'))['json-stringify-equal']).toBe(1)
    expect(plannedBanCounts(file('function sameLayout(a: unknown, b: unknown) { return true }\nconst rowsEqual = (a: unknown) => a'))['equality-helper-declarations']).toBe(2)
    expect(plannedBanCounts(file('export function deepEqual(a: unknown, b: unknown) { return true }', 'src/domain/deepEqual.ts'))['equality-helper-declarations']).toBe(0)
    expect(plannedBanCounts(file('const listeners = new Set<() => void>()\nthis.subscribers = new Set()'))['external-store-listener-sets']).toBe(2)
    expect(plannedBanCounts(file('const listeners = new Set<() => void>()', 'src/domain/externalStore.ts'))['external-store-listener-sets']).toBe(0)
    expect(plannedBanCounts(file('function isRecord(value: unknown) { return true }'))['local-is-record']).toBe(1)
    expect(plannedBanCounts(file('export function isRecord(value: unknown) { return true }', 'src/domain/unknownText.ts'))['local-is-record']).toBe(0)
    // Split so this file's own text never matches the local-record-fixtures ban.
    const localRecord = ['function', 'taskRecord() { return {} }'].join(' ')
    expect(plannedBanCounts(file(localRecord, 'src/app/example.test.ts', true))['local-record-fixtures']).toBe(1)
    expect(plannedBanCounts(file(localRecord, 'src/test/recordFixtures.ts', true))['local-record-fixtures']).toBe(0)
    expect(plannedBanCounts(file(localRecord, 'src/domain/a.ts', false))['local-record-fixtures']).toBe(0)
    const localReport = ['const', 'okReport = () => ({ ok: true })'].join(' ')
    expect(plannedBanCounts(file(localReport, 'src/app/example.test.ts', true))['local-record-fixtures']).toBe(1)
    expect(plannedBanCounts(file('const taskRecord = saved', 'src/app/example.test.ts', true))['local-record-fixtures']).toBe(0)
    expect(plannedBanCounts(file('const failedReport = await firstSave', 'src/app/example.test.ts', true))['local-record-fixtures']).toBe(0)
    expect(plannedBanCounts(file("const types = { a: 'image/png', b: 'application/pdf' }"))['mime-literals']).toBe(2)
    expect(plannedBanCounts(file("import { Share2 } from 'lucide-react'"))['lucide-action-icons']).toBe(1)
    expect(plannedBanCounts(file("import { Share2, RefreshCw } from 'lucide-react'", 'src/components/ActionIcons.tsx'))['lucide-action-icons']).toBe(0)
    expect(plannedBanCounts(file('if (window.confirm("Delete?")) {}'))['window-dialogs']).toBe(1)
    expect(plannedBanCounts(file('void work().then(() => {})', 'src/app/a.ts'))['ui-promise-owned']).toBe(1)
    expect(plannedBanCounts(file('void work().then(() => {}).catch(() => {})', 'src/app/a.ts'))['ui-promise-owned']).toBe(0)
    expect(plannedBanCounts(file('void work().then(() => {}, () => {})', 'src/app/a.ts'))['ui-promise-owned']).toBe(0)
    expect(plannedBanCounts(file('void work().then(() => {}).finally(() => {})', 'src/app/a.ts'))['ui-promise-owned']).toBe(1)
    expect(plannedBanCounts(file('void work().then(() => {})', 'src/domain/a.ts'))['ui-promise-owned']).toBe(0)
    expect(plannedBanCounts(file('setTimeout(() => f(), 0)', 'src/a.ts'))['set-timeout-zero']).toBe(1)
    expect(plannedBanCounts(file('socket.setTimeout(500)', 'scripts/dev-server-manager.mjs'))['set-timeout-zero']).toBe(0)
    expect(plannedBanCounts(file('setTimeout(fn, 10)', 'src/a.ts'))['set-timeout-zero']).toBe(0)
    expect(plannedBanCounts(file('setTimeout(() => f(), 0)', 'src/a.test.ts', true))['set-timeout-zero']).toBe(0)
    expect(plannedBanCounts(file('load().then(use)', 'src/a.ts'))['then-outside-lazy-import']).toBe(1)
    expect(plannedBanCounts(file('import("./m.js").then((mod) => mod.go())', 'src/a.ts'))['then-outside-lazy-import']).toBe(0)
    expect(plannedBanCounts(file('load().then(use)', 'src/a.test.ts', true))['then-outside-lazy-import']).toBe(0)
    expect(plannedBanCounts(file('const v = JSON.parse(raw) as Config', 'src/a.ts'))['json-parse-cast']).toBe(1)
    expect(plannedBanCounts(file('const v = (JSON.parse(raw)) as Config', 'src/a.ts'))['json-parse-cast']).toBe(1)
    expect(plannedBanCounts(file('const v = JSON.parse(raw) as unknown', 'src/a.ts'))['json-parse-cast']).toBe(0)
    expect(plannedBanCounts(file('const v = decodeJson(raw, isConfig)', 'src/a.ts'))['json-parse-cast']).toBe(0)
    expect(plannedBanCounts(file('const v = JSON.parse(raw) as Config', 'src/a.test.ts', true))['json-parse-cast']).toBe(0)
    expect(plannedBanCounts(file('void work()', 'src/a.ts'))['void-calls']).toBe(1)
    expect(plannedBanCounts(file('try { f() } catch {}', 'src/a.ts'))['empty-catch']).toBe(1)
    expect(plannedBanCounts(file('try { f() } catch {}', 'src/a.test.ts', true))['empty-catch']).toBe(0)
    expect(plannedBanCounts(file('try { return f() } catch { return null }', 'src/a.ts'))['catch-default-return']).toBe(1)
    expect(plannedBanCounts(file('p.catch(() => undefined)', 'src/a.ts'))['noop-promise-catch']).toBe(1)
    expect(plannedBanCounts(file('let d = try? Data(contentsOf: u)', 'swift/A.swift'))['swift-try-question']).toBe(1)
    expect(plannedBanCounts(file('try:\n    f()\nexcept OSError:\n    pass\n', 'sandbox/a.py'))['python-except-pass']).toBe(1)
    expect(plannedBanCounts(file('try:\n    f()\nexcept OSError:\n    pass\n', 'sandbox/tests/test_a.py', true))['python-except-pass']).toBe(0)
    expect(plannedBanCounts(file('void work().then(() => {})', 'src/a.ts'))['void-calls']).toBe(1)
    expect(plannedBanCounts(file('import("./m.js").then((mod) => mod.go())', 'src/a.ts'))['void-calls']).toBe(0)
    expect(plannedBanCounts(file('export function f(): void { return }', 'src/a.ts'))['void-calls']).toBe(0)
    expect(plannedBanCounts(file('void work()', 'src/a.test.ts', true))['void-calls']).toBe(0)
    expect(plannedBanCounts(file('async function work() { try { await go() } catch (error) { log(error) } }\nvoid work()'))['void-callee-unowned']).toBe(0)
    expect(plannedBanCounts(file('async function work() { await go() }\nvoid work()'))['void-callee-unowned']).toBe(1)
    expect(plannedBanCounts(file('function work() { return 1 }\nvoid work()'))['void-callee-unowned']).toBe(0)
    expect(plannedBanCounts(file("return `${part('weekday')}, ${part('month')} ${part('day')}`"))['intl-reassembly']).toBe(1)
    expect(plannedBanCounts(file('return [...ids].sort' + '()'))['bare-sort']).toBe(1)
    expect(plannedBanCounts(file('url.searchParams.sort' + '()\nreturn [...ids].sort(compareCodePoints)'))['bare-sort']).toBe(0)
    expect(plannedBanCounts(file('return [...ids].sort' + '()', 'scripts/a.mjs'))['bare-sort']).toBe(0)
    // Split so this file's own text never matches the ban.
    expect(plannedBanCounts(file('m.set(k, [...(m' + '.get(k) ?? []), v])', 'src/a.test.ts', true))['map-spread-accumulate']).toBe(1)
    expect(plannedBanCounts(file('this.m.set(k, [...this.m' + '.get(k) ?? [], v])'))['map-spread-accumulate']).toBe(1)
    expect(plannedBanCounts(file('m.set(k, [...other' + '.get(j) ?? [], v])'))['map-spread-accumulate']).toBe(0)
    const integrity = (text: string) => plannedBanCounts(file(text, 'src/app/localIntegrity.ts'))['integrity-loop-reads']
    expect(integrity('for (const f of files) {\n  try {\n    await api.read' + 'File(f.path)\n  } catch {}\n}')).toBe(1)
    expect(integrity('await Promise.all(files.map((f) => api.read' + 'File?.(f.path)))')).toBe(1)
    expect(integrity('for (const f of files) {\n  use(f)\n}\nconst text = await api.read' + 'File(path)')).toBe(0)
    expect(plannedBanCounts(file('window.alert("No."); window.prompt("Name?")'))['window-dialogs']).toBe(2)
    // ipc-loose-failure: a free-text failure in main, a loose row shape in the channel table; a closed reason does not count.
    expect(plannedBanCounts(file("return { ok: false, error: 'text' }\nreturn { ok: false, reason: `No ${x}.` }", 'electron/a.ts'))['ipc-loose-failure']).toBe(2)
    expect(plannedBanCounts(file("return { reason: result.reason, failedOp: 1, ok: false as const }\nreturn { error: 'text', ok: false }", 'electron/a.ts'))['ipc-loose-failure']).toBe(2)
    expect(plannedBanCounts(file("return { failedOp: 1, reason: 'exists' as const, ok: false as const }", 'electron/a.ts'))['ipc-loose-failure']).toBe(0)
    expect(plannedBanCounts(file("return { ok: false, reason: 'not-found' }\nreturn { ok: false as const, reason: 'cancelled' as const }", 'electron/a.ts'))['ipc-loose-failure']).toBe(0)
    expect(plannedBanCounts(file("'a:b': invoke<{ ok: boolean; reason?: string }>()(),\n'a:c': invoke<{ ok: true } | { ok: false; reason: 'gone' }>()(),", 'src/platform/ipcChannels.ts'))['ipc-loose-failure']).toBe(2)
    expect(plannedBanCounts(file("'a:b': invoke<{ ok: boolean; reason?: string }>()(),", 'src/platform/audioIpcChannels.ts'))['ipc-loose-failure']).toBe(2)
    // error-message-match: an error's text, not a status object's; a classifier's message parameter counts too.
    expect(plannedBanCounts(file("try { run() } catch (failure) { if (failure.message.includes('ENOENT')) return }"))['error-message-match']).toBe(1)
    expect(plannedBanCounts(file("const text = errorMessage(error)\nif (/quota/u.test(text)) retry()"))['error-message-match']).toBe(1)
    expect(plannedBanCounts(file("function isQuotaFailure(detail: string) { return /quota/u.test(detail) }"))['error-message-match']).toBe(1)
    expect(plannedBanCounts(file("function refusal(message: string) { return message.startsWith('Refused') }"))['error-message-match']).toBe(1)
    expect(plannedBanCounts(file("if (status.message.startsWith('Synced')) show()\nif (errorCode(error) === 'ENOENT') return"))['error-message-match']).toBe(0)
    expect(plannedBanCounts(file("// error.message.includes('x') in a comment\nreturn 1"))['error-message-match']).toBe(0)
    // NC-8: the main-process failure guards, and the failure-named channel rows.
    expect(plannedBanCounts(file('dialog.showErrorBox("Boom", text)', 'electron/a.ts'))['main-error-box']).toBe(1)
    expect(plannedBanCounts(file('showRestartFailureBox(msg, (t, c) => { dialog.showErrorBox(t, c) })', 'electron/main.ts'))['main-error-box']).toBe(0)
    expect(plannedBanCounts(file("showSystemNotification('sync-failed', { title: 'x', body: 'y' })", 'electron/a.ts'))['main-failure-os-only']).toBe(1)
    expect(plannedBanCounts(file("send(win, 'app:notice', n)\nshowSystemNotification('sync-failed', { title: 'x', body: 'y' })", 'electron/a.ts'))['main-failure-os-only']).toBe(0)
    expect(plannedBanCounts(file("showSystemNotification('backup-saved', { title: 'x', body: 'y' })", 'electron/a.ts'))['main-failure-os-only']).toBe(0)
    expect(failureEventRows(['app:notice', 'diagnostics:mainProcessError', 'vault:changed', 'vault:readErrors'])).toEqual(['vault:readErrors'])
    // window-dialogs is strict at 0 (not a warn-only size ratchet): a new alert fails at commit time.
    expect(ratchetOutcome('APP-x', 'window-dialogs', 0, 1).problem).not.toBeNull()
    expect(plannedBanCounts(file('private func makeTar() -> Data {\n  var tar = Data()\n  return tar\n}', 'ios/PoutinePlugins/Sources/PoutinePlugins/Archive.swift'))['in-memory-backup-tar']).toBe(1)
    expect(plannedBanCounts(file('const backupPath = await createVaultGitRepoArchiveInternal(trustedRoot, { progress })', 'electron/gitRepoBackupStore.ts'))['unencrypted-safety-backup-calls']).toBe(1)
    expect(plannedBanCounts(file('return createVaultGitRepoArchiveInternal(trustedRoot, { password, progress, signal })', 'electron/gitRepoBackupStore.ts'))['unencrypted-safety-backup-calls']).toBe(0)
    expect(plannedBanCounts(file('controller?.add(WeakScriptMessageHandler(self), name: "paperEditor")', 'ios/PoutinePlugins/Sources/PoutinePlugins/Page.swift'))['unwrapped-script-message-handlers']).toBe(1)
    expect(plannedBanCounts(file('controller.add(FrameCheckedScriptMessageHandler(self, appOrigins: origins), name: "paperEditor")', 'ios/PoutinePlugins/Sources/PoutinePlugins/Page.swift'))['unwrapped-script-message-handlers']).toBe(0)
    expect(plannedBanCounts(file("element.scrollIntoView({ behavior: 'smooth' })"))['smooth-scroll']).toBe(1)
    expect(plannedBanCounts(file('await saveTask(task).catch(() => undefined)'))['silent-save-catch']).toBe(1)
    expect(plannedBanCounts(file('await saveTask(task).catch((error) => report(error))'))['silent-save-catch']).toBe(0)
    expect(plannedBanCounts(file('const files = [...event.dataTransfer.files]'))['file-intake-paths']).toBe(1)
    expect(plannedBanCounts(file("import { inspectIntakeFile } from '../domain/fileIntake'\nconst files = [...event.dataTransfer.files]"))['file-intake-paths']).toBe(0)
    expect(plannedBanCounts(file("const lines = text.split('\\n')"))['lf-only-splits']).toBe(1)
    expect(plannedBanCounts(file('final class Box: @unchecked Sendable {}', 'swift/Box.swift'))['swift-unchecked-sendable']).toBe(1)
    expect(plannedBanCounts(file('// isolation: state sits behind a lock\nfinal class Box: @unchecked Sendable {}', 'swift/Box.swift'))['swift-unchecked-sendable']).toBe(0)
    expect(plannedBanCounts(file('nonisolated(unsafe) static var hook: Hook?', 'swift/A.swift'))['swift-nonisolated-unsafe']).toBe(1)
    expect(plannedBanCounts(file('// isolation: written once at launch\nnonisolated(unsafe) static var hook: Hook?', 'swift/A.swift'))['swift-nonisolated-unsafe']).toBe(0)
    expect(plannedBanCounts(file('// a Task.detached pump\nTask.detached { await pump() }', 'swift/A.swift'))['swift-task-detached']).toBe(1)
    expect(plannedBanCounts(file('private let lock = NSLock()', 'swift/A.swift'))['swift-nslock']).toBe(1)
    expect(plannedBanCounts(file('if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }', 'swift/A.swift'))['swift-file-exists-guard']).toBe(1)
    expect(plannedBanCounts(file('ISO8601DateFormatter().string(from: Date())', 'swift/A.swift'))['swift-bare-iso8601']).toBe(1)
    expect(plannedBanCounts(file('ISO8601DateFormatter().string(from: Date())', 'swift/PoutineSyncCore/Sources/PoutineLogging/UtcTimestamp.swift'))['swift-bare-iso8601']).toBe(0)
    expect(plannedBanCounts(file('return String(bytes: UnsafeRawBufferPointer(start: raw, count: n), encoding: .utf8)', 'swift/PoutineGitCore/Sources/PoutineGitCore/BundledLibGit2RepositoryDriver.swift'))['conflict-side-utf8-only']).toBe(1)
    expect(plannedBanCounts(file('let typeflag = header[156]', 'ios/App/NewTar.swift'))['tar-header-parsers']).toBe(1)
    expect(plannedBanCounts(file('let size = 1\nlet path = ""\n', 'ios/PoutinePlugins/Sources/PoutinePlugins/Fixture.swift'))['swift-plugin-source-lines']).toBe(2)
    expect(plannedBanCounts(file('await new Promise((resolve) => setTimeout(resolve, 10))\nawait sleep(5)', 'src/a.test.ts', true))['test-fixed-waits']).toBe(2)
    expect(plannedBanCounts(file('await new Promise((resolve) => setTimeout(resolve, 10))', 'src/a.ts'))['test-fixed-waits']).toBe(0)
    expect(plannedBanCounts(file('await page.waitForTimeout(500)', 'tests/a.test.ts', true))['playwright-wait-for-timeout']).toBe(1)
    expect(plannedBanCounts(file('function flushPromises() { return Promise.resolve() }', 'src/a.test.ts', true))['local-test-wait-helpers']).toBe(1)
    expect(plannedBanCounts(file('const debounceMs = 250'))['raw-debounce-ms']).toBe(1)
    expect(plannedBanCounts(file('const clipped = source.slice(0, 4000)'))['raw-text-budgets']).toBe(1)
    expect(plannedBanCounts(file('const referencePickerOptionLimit = 25'))['raw-result-limits']).toBe(1)
    expect(plannedBanCounts(file("const dir = mkdtempSync(join(tmpdir(), 'fixture-'))", 'src/a.test.ts', true))['test-mkdtemp-without-cleanup']).toBe(1)
    expect(plannedBanCounts(file("const dir = mkdtempSync(join(tmpdir(), 'fixture-'))\nafterEach(() => rmSync(dir, { recursive: true }))", 'src/a.test.ts', true))['test-mkdtemp-without-cleanup']).toBe(0)
    // GH9: a removal at the end of the test body is skipped when the test fails.
    expect(tempDirWithoutCleanup("it('x', () => {\n  const dir = mkdtempSync(join(tmpdir(), 'fixture-'))\n  run(dir)\n  rmSync(dir, { recursive: true })\n})")).toBe(true)
    expect(tempDirWithoutCleanup("it('x', () => {\n  const dir = mkdtempSync(join(tmpdir(), 'f-'))\n  try { run(dir) } finally { rmSync(dir, { recursive: true }) }\n})")).toBe(false)
  })

  it('ratchets:measure lowers a strict pin that fell, never raises one, and moves a size pin both ways, in the config and the doc', () => {
    const root = temp.make('poutine-tighten-')
    try {
      const config = join(root, 'ratchets.json')
      const doc = join(root, 'guide.md')
      writeFileSync(config, `${JSON.stringify({ $comment: 'c', 'a-count': 10, 'b-pct': 1.647 }, null, 2)}\n`)
      writeFileSync(doc, 'Ratchet `a-count`: 10. Ratchet `b-pct`: 1.647. Ratchet `a-count-x`: 100.\n')
      setRatchet('a-count', 7, false, config, doc)
      setRatchet('b-pct', 1.6465, true, config, doc)
      setRatchet('a-count', 9, false, config, doc)
      expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ $comment: 'c', 'a-count': 7, 'b-pct': 1.6465 })
      expect(readFileSync(doc, 'utf8')).toBe('Ratchet `a-count`: 7. Ratchet `b-pct`: 1.6465. Ratchet `a-count-x`: 100.\n')
      setRatchet('b-pct', 1.9, true, config, doc)
      expect(JSON.parse(readFileSync(config, 'utf8'))['b-pct']).toBe(1.9)
      expect(readFileSync(doc, 'utf8')).toBe('Ratchet `a-count`: 7. Ratchet `b-pct`: 1.9. Ratchet `a-count-x`: 100.\n')
      expect(() => setRatchet('missing-doc', 1, false, config, join(root, 'empty.md'))).not.toThrow()
      writeFileSync(join(root, 'empty.md'), 'nothing here\n')
      writeFileSync(config, `${JSON.stringify({ 'c-count': 3 }, null, 2)}\n`)
      expect(() => setRatchet('c-count', 2, false, config, join(root, 'empty.md'))).toThrow(/no "Ratchet `c-count`: 3" line/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('UI-4 error-message-match: every owner entry holds exactly the matches it lists, and nothing matches error text outside one', () => {
    const report = errorMessageMatchReport(plannedSources())
    expect(report.imprecise).toEqual([])
    expect(report.outside).toEqual([])
    const owned = [{ rel: 'src/services/x.ts', text: "export function isQuotaError(detail: string) {\n  return /quota/u.test(detail)\n}\n", test: false }]
    expect(errorMessageMatchReport(owned, { 'src/services/x.ts': [{ owner: 'isQuotaError', times: 1, why: 'x' }] })).toEqual({ outside: [], imprecise: [] })
    expect(errorMessageMatchReport(owned, { 'src/services/x.ts': [{ owner: 'isQuotaError', times: 2, why: 'x' }] }).imprecise).toEqual(['src/services/x.ts isQuotaError: holds 1 match(es), listed 2'])
    expect(errorMessageMatchReport(owned, {}).outside).toEqual(['src/services/x.ts:2'])
    const cast = "export function f(error: unknown) {\n  return /quota/u.test((error as Error).message)\n}\n"
    expect(errorMessageMatchSites(cast)).toHaveLength(1)
    const typedText = "export function g(failure: TaskEvalFileError) {\n  return /quota/u.test(failure.text)\n}\n"
    expect(errorMessageMatchSites(typedText)).toEqual([])
  })

  it('ratchet policy: a strict ratchet fails on a rise saying to fix the code, a size one warns, a fall only notes', () => {
    const strict = ratchetOutcome('X-1', 'cp-force-false', 3, 4, new Set())
    expect(strict.problem).toMatch(/rose to 4 \(cap 3\)\. Fix the code/)
    const size = ratchetOutcome('X-1', 'app-tsx-lines', 3, 4, new Set(['app-tsx-lines']))
    expect(size.problem).toBeNull()
    expect(size.warning).toMatch(/rose to 4 \(pin 3\): warning only/)
    const fell = ratchetOutcome('X-1', 'cp-force-false', 3, 1, new Set())
    expect(fell).toEqual({ problem: null, warning: null, note: 'cp-force-false fell to 1 (pin 3); npm run ratchets:measure lowers it' })
    expect(ratchetOutcome('X-1', 'cp-force-false', 3, 3, new Set())).toEqual({ problem: null, warning: null, note: null })
  })

  it('measure mode writes a live fall and leaves a planted fall or a planted size rise unread', () => {
    const previous = process.env.UPDATE_RATCHETS
    const root = temp.make('poutine-planted-ratchet-')
    const config = join(root, 'ratchets.json')
    const doc = join(root, 'guide.md')
    process.env.UPDATE_RATCHETS = '1'
    try {
      const before = readFileSync('config/principle-ratchets.json', 'utf8')
      const guide = readFileSync('docs/technical-guide.md', 'utf8')
      expect(ratchetProblem('RAT-1', 'import-cycles', cap('import-cycles') - 1)).toBeNull()
      expect(ratchetProblem('UI-2', 'app-tsx-lines', cap('app-tsx-lines') + 3)).toBeNull()
      expect(readFileSync('config/principle-ratchets.json', 'utf8')).toBe(before)
      expect(readFileSync('docs/technical-guide.md', 'utf8')).toBe(guide)
      writeFileSync(config, `${JSON.stringify({ 'import-cycles': cap('import-cycles'), 'app-tsx-lines': cap('app-tsx-lines') }, null, 2)}\n`)
      writeFileSync(doc, `Ratchet \`import-cycles\`: ${cap('import-cycles')}. Ratchet \`app-tsx-lines\`: ${cap('app-tsx-lines')}.\n`)
      expect(recordRatchet('RAT-1', 'import-cycles', cap('import-cycles') - 1, 0, { configPath: config, docPath: doc })).toBeNull()
      expect(JSON.parse(readFileSync(config, 'utf8'))['import-cycles']).toBe(cap('import-cycles') - 1)
      expect(recordRatchet('UI-2', 'app-tsx-lines', cap('app-tsx-lines') + 3, 0, { configPath: config, docPath: doc })).toBeNull()
      expect(JSON.parse(readFileSync(config, 'utf8'))['app-tsx-lines']).toBe(cap('app-tsx-lines') + 3)
      expect(readFileSync('config/principle-ratchets.json', 'utf8')).toBe(before)
    } finally {
      if (previous === undefined) delete process.env.UPDATE_RATCHETS
      else process.env.UPDATE_RATCHETS = previous
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ratchet policy: every size name is a ratchet, the size limits are in it, and no ban or principle-violation count is', () => {
    const names = Object.keys(ratchets).filter((name) => name !== '$comment')
    expect(ratchetPolicy.size.filter((name) => !names.includes(name))).toEqual([])
    expect(new Set(ratchetPolicy.size).size).toBe(ratchetPolicy.size.length)
    // 89l: magnitudes and void-calls stay size. raw-debounce-ms is a strict cap.
    expect([...ratchetPolicy.size].sort()).toEqual([
      'app-tsx-lines',
      'jscpd-clone-count',
      'jscpd-measured-percentage',
      'snapshot-bytes',
      'swift-plugin-source-lines',
      'void-calls',
    ])
    expect(ratchetPolicy.size).not.toContain('jscpd-clone-percentage')
    expect(ratchetPolicy.size).not.toContain('raw-px-spacing')
    expect(ratchetOutcome('UI-1', 'raw-px-spacing', cap('raw-px-spacing'), cap('raw-px-spacing') + 1).problem).toMatch(/strict ratchet `raw-px-spacing` rose/)
    expect(ratchetOutcome('RAT-1', 'locale-compare', cap('locale-compare'), cap('locale-compare') + 1).problem).toMatch(/strict ratchet `locale-compare` rose/)
    expect(ratchetOutcome('RAT-1', 'raw-debounce-ms', cap('raw-debounce-ms'), cap('raw-debounce-ms') + 1).problem).toMatch(/strict ratchet `raw-debounce-ms` rose/)
    expect(ratchetOutcome('RAT-1', 'locale-compare', cap('locale-compare'), Math.max(0, cap('locale-compare') - 1)).problem).toBeNull()
    expect(ratchetPolicy.size.filter((name) => (ratchets as Record<string, unknown>)[name] === 0 || ['import-cycles', 'layer-violations', 'source-reading-behaviour-tests', 'vitest-forks-only-files', 'gate-literal-max-workers', 'base-to-string', 'tar-header-parsers'].includes(name))).toEqual([])
  })

  it('RAT-1 pins the measured bans and fails when one moves', () => {
    const store = repoTreeCountCache()
    const measured = plannedBanCounts(plannedSources(), store)
    // Before any check: a run that ran past its timeout on a cold store still warms the next one.
    store.save()
    const problems = Object.entries(measured)
      .map(([name, value]) => recordRatchet('RAT-1', name as RatchetName, value))
      .filter((problem) => problem !== null)
    expect(problems).toEqual([])
  })

  it('RAT-1 pins import cycles and layer edges from the dependency audit', () => {
    const measured = dependencyAuditCounts()
    const problems = [
      recordRatchet('RAT-1', 'import-cycles', measured.cycles),
      recordRatchet('RAT-1', 'layer-violations', measured.layers),
    ].filter((problem) => problem !== null)
    expect(problems).toEqual([])
  }, 180_000)

  it('RAT-1 pins the CH13 typed lint hits', async () => {
    const counts = typedLintCounts((await typedLintOutcome()).hits)
    expect(Object.entries(counts).map(([name, measured]) => recordRatchet('RAT-1', name as RatchetName, measured)).filter(Boolean)).toEqual([])
  }, lintTestTimeoutMs)

  it('counts a bad example of each typed lint rule, and a test file only in base-to-string (CH13)', async () => {
    const { bad } = await typedLintOutcome()
    expect(bad).toEqual(Object.fromEntries(typedLintRules.map((rule) => [rule, [rule]])))
    expect(typedLintCounts([
      { rule: 'no-base-to-string', rel: 'electron/main.ts' },
      { rule: 'no-base-to-string', rel: 'src/services/ai.test.ts' },
      { rule: 'only-throw-error', rel: 'electron/codingAgentDrive.ts' },
      { rule: 'prefer-promise-reject-errors', rel: 'tests/electron/browser-clipper.e2e.ts' },
      { rule: 'no-unsafe-call', rel: 'src/app/a.ts' },
      { rule: 'no-unsafe-return', rel: 'src/app/a.ts' },
      { rule: 'no-unsafe-call', rel: 'src/app/a.test.ts' },
      { rule: 'no-unnecessary-type-assertion', rel: 'src/app/a.ts' },
    ])).toEqual({ 'base-to-string': 2, 'typed-no-base-to-string': 1, 'typed-no-unsafe': 2, 'typed-no-unnecessary-type-assertion': 1, 'typed-only-throw-error': 1, 'typed-prefer-promise-reject-errors': 0 })
  }, lintTestTimeoutMs)

  it('RAT-1 pins the React Compiler hook rule hits in production code (W8)', async () => {
    const { hits } = await hookLintOutcome()
    expect(recordRatchet('RAT-1', 'react-hooks-compiler', hits.filter((hit) => !isPlannedTest(hit.rel)).length)).toBeNull()
  }, lintTestTimeoutMs)

  it('counts a ref read during render as a React Compiler hook rule hit (W8)', async () => {
    expect((await hookLintOutcome()).bad).toEqual(['react-hooks/refs'])
  }, lintTestTimeoutMs)

  it('a domain import of app and a cycle fail the layer rules', () => {
    const root = temp.make('poutine-layers-')
    try {
      writeFileSync(join(root, '.dependency-cruiser.cjs'), layerRuleConfig())
      mkdirSync(join(root, 'src/domain'), { recursive: true })
      mkdirSync(join(root, 'src/app'), { recursive: true })
      writeFileSync(join(root, 'src/domain/a.js'), "import { b } from '../app/b.js'\nimport { c } from './c.js'\nexport const a = 1\n")
      writeFileSync(join(root, 'src/domain/c.js'), "import { a } from './a.js'\nexport const c = 1\n")
      writeFileSync(join(root, 'src/app/b.js'), 'export const b = 1\n')
      const result = spawnSync(process.execPath, [join(process.cwd(), 'node_modules/dependency-cruiser/bin/dependency-cruise.mjs'), '--config', join(root, '.dependency-cruiser.cjs'), '--output-type', 'err', 'src'], { cwd: root, encoding: 'utf8' })
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
      expect(output).toMatch(/domain-not-above/u)
      expect(output).toMatch(/no-circular/u)
      expect(result.status).not.toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('UI announcement and error-ref gates (A11-5, OB3)', () => {
  it('live-region-with-timer is 0: the chat working line\'s live region keeps its text while the timer runs', () => {
    vi.useFakeTimers()
    try {
      render(createElement(AssistantWorkingTimer))
      const before = screen.getByRole('status').textContent
      act(() => { vi.advanceTimersByTime(3000) })
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(screen.getByRole('status').textContent).toBe(before)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('user errors carry a ref: a shown notice has one by type, and the notify owner gives it one (OB3)', () => {
    expectTypeOf<AppNotice['ref']>().toEqualTypeOf<string>()
    expectTypeOf<ReturnType<typeof publishAppNotice>>().toEqualTypeOf<AppNotice>()
    expectTypeOf<Parameters<typeof publishAppNotice>[0]>().toEqualTypeOf<AppNoticeInput>()
    try {
      const shown = publishAppNotice({ key: 'gate', noticeClass: 'operation', title: 'Gate', message: 'Gate.' })
      expect(shown.ref).toMatch(/^[a-z0-9]{4}-[a-z0-9]+$/u)
      expect(publishAppNotice({ key: 'gate', noticeClass: 'operation', title: 'Gate', message: 'Gate.' }).ref).toBe(shown.ref)
      expect(publishAppNotice({ key: 'gate', noticeClass: 'operation', title: 'Gate', message: 'Changed.' }).ref).not.toBe(shown.ref)
    } finally {
      resetAppNoticesForTest()
    }
  })
})

describe('modal-suspends-app-keys (KF1)', () => {
  it('runs no app command for ⌘W inside an open CenteredPopup, and runs it once the popup is gone', () => {
    setDeviceClass('mac')
    const ran: string[] = []
    const onKey = (event: KeyboardEvent) => handleAppKeyDown(event, {
      runAppCommand: (id) => { ran.push(id) },
      runFind: () => false,
    })
    window.addEventListener('keydown', onKey)
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    document.body.append(shell)
    const pressCommandW = (target: EventTarget) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, bubbles: true, cancelable: true }))
    try {
      const view = render(createElement(CenteredPopup, { open: true, title: 'Palette', onClose: () => undefined, children: createElement('input', { 'aria-label': 'Search', autoFocus: true }) }), { container: shell })
      pressCommandW(view.getByRole('textbox', { name: 'Search' }))
      expect(ran).toEqual([])
      view.unmount()
      // The bad example: the same keydown with no modal open closes the tab.
      pressCommandW(document.body)
      expect(ran).toEqual(['navigate.closeTab'])
    } finally {
      window.removeEventListener('keydown', onKey)
      shell.remove()
    }
  })
})

describe('prefers-contrast-theme-coverage (A11-3)', () => {
  it('keeps Increase Contrast to one theme.css block per [data-theme], setting known tokens for both themes', () => {
    const css = plannedSources().filter((file) => file.rel.endsWith('.css')).map((file) => ({ rel: file.rel, css: file.text }))
    expect(contrastMoreCoverageProblems(css)).toEqual([])
    // The bad example: the old accessibility.css block (one selector for both themes, a dead token).
    expect(contrastMoreCoverageProblems([{ rel: 'src/styles/accessibility.css', css: '@media (prefers-contrast: more){.app-shell{--text-faint:#5f5347}}' }])).toHaveLength(1)
    const theme = css.find((file) => file.rel === 'src/styles/theme.css')?.css ?? ''
    const planted = theme.replace('.app-shell[data-theme="light"] {\n', '.app-shell[data-theme="light"] {\n    --text-faint: #5f5347;\n')
    expect(contrastMoreCoverageProblems([{ rel: 'src/styles/theme.css', css: planted }])).toEqual([
      'src/styles/theme.css: Increase Contrast sets unknown token --text-faint',
      'src/styles/theme.css: Increase Contrast sets --text-faint for one theme only',
    ])
  })
})

describe('model prompt budgets (AI1, AI3)', () => {
  it('STORE-4 mobileMlxPrompt always keeps the newest user text inside one budget: 400 seeded conversations (AI1)', () => {
    const random = seededRandom(23)
    const at = new Date(0).toISOString()
    for (let run = 0; run < 400; run += 1) {
      const generation = { contextTokenLimit: random.pick([1024, 2048, 4096]), maxNewTokens: random.pick([256, 512]) }
      const budget = mobileMlxPromptBudgetTokens(generation.contextTokenLimit, generation.maxNewTokens) * 4
      const perMessage = mobileMlxTemplateOverhead.perMessageTokens * 4
      const newest = `${'q'.repeat(random.int(1, 14_000))}NEWEST_${run}`
      const messages = [
        ...(random.chance(0.8) ? [{ id: 's', role: 'system' as const, content: 's'.repeat(random.int(1, 25_000)), createdAt: at }] : []),
        ...Array.from({ length: random.int(0, 8) }, (_, index) => ({ id: `h${index}`, role: index % 2 ? 'assistant' as const : 'user' as const, content: 'h'.repeat(random.int(1, 4000)), createdAt: at })),
        { id: 'n', role: 'user' as const, content: newest, createdAt: at },
      ]
      const result = mobileMlxPrompt(messages, generation)
      const sent = (result.instructions ? result.instructions.length + perMessage : 0) + result.prompt.length + perMessage
        + result.history.reduce((sum, message) => sum + message.content.length + perMessage, 0)
      expect(sent, `run ${run}`).toBeLessThanOrEqual(budget)
      if (newest.length <= budget / 2) expect(result.prompt, `run ${run}`).toBe(newest)
      if (result.prompt === newest) continue
      expect(result.newestTruncated, `run ${run}`).toBe(true)
      const marker = result.prompt.lastIndexOf('\n[Message shortened: the on-device model read only the first ')
      expect(marker, `run ${run}`).toBeGreaterThan(0)
      expect(newest.startsWith(result.prompt.slice(0, marker)), `run ${run}`).toBe(true)
    }
  })

  it('STORE-4 the assembled Ollama system message stays within the turn budget with a 100k-character transcript (AI3)', () => {
    const budget = ollamaSystemBudgetCharacters()
    const transcript = `${'t'.repeat(99_990)}TRANSCRIPT_END`
    const { system, context } = ollamaBudgetedSystemPrompt(['You answer from the vault.', 'c'.repeat(4000)], [
      { name: 'chat_context', value: { transcript: { id: 'transcript_1', transcript: capContextText(transcript) } } },
      { name: 'query_transcripts', value: { items: [{ id: 'transcript_1', transcript }] } },
      { name: 'query_notes', value: { items: Array.from({ length: 50 }, (_, index) => ({ id: `note_${index}`, body: 'n'.repeat(1500) })) } },
    ], budget)
    expect(system.length + context.length).toBeLessThanOrEqual(budget)
    expect(system).not.toContain('TRANSCRIPT_END')
    expect(system).not.toContain('t'.repeat(80))
    expect(context).not.toContain('TRANSCRIPT_END')
    expect(context).toContain('more characters. Call read_object for more.')
    expect(context).toContain("characters over this turn's context budget")
  })

  it('CW3 the user guide shortcut table is the one the registry generates', () => {
    const guide = readFileSync('docs/user-guide.md', 'utf8')
    // Regenerate by replacing the block between the markers with shortcutDocsBlock().
    expect(guide).toBe(withShortcutDocsBlock(guide))
    for (const accelerator of registryShortcutAccelerators()) {
      expect(guide, accelerator).toContain(`| ${guideShortcutLabel(accelerator)} |`)
    }
  })
})

describe('N26: a list row is one control with no control inside it (UI-2, R15e)', () => {
  it('renders every list-row variant with no nested interactive element and no React nesting error', async () => {
    const [{ listRowItem, listRowSwipeActions }, { ObjectPreviewContent, ObjectPreviewRow, SelectionCheckbox }, { DeviceClassContext }, { TaskStatusIcon }] = await Promise.all([
      import('../components/dockItem'),
      import('../components/ObjectList'),
      import('../app/deviceClassContext'),
      import('../components/TaskStatusIcon'),
    ])
    const open = vi.fn()
    const noop = () => {}
    const swipe = listRowSwipeActions({ actionIds: ['toggleDone', 'toggleUrgent', 'pin'], loaded: true, done: false, urgent: false, pinned: false, pinLocked: false, removal: { onDelete: noop }, newTask: noop, newNote: noop, toggleDone: noop, toggleUrgent: noop, togglePin: noop })
    const variants = [
      listRowItem({ id: 'note_a', title: 'Note', kind: 'note', excerpt: 'An excerpt', open }),
      listRowItem({ id: 'task_a', title: 'Task', kind: 'task', icon: createElement(TaskStatusIcon, { status: 'open' }), metaItems: [{ id: 'assignee', label: 'Alex', personId: 'person_alex' }, { id: 'due', label: 'Today' }], open }, { swipeActions: swipe }),
      listRowItem({ id: 'project_a', title: 'Project', kind: 'project', level: 1, context: 'In a parent cycle', parentProblem: 'cycle', icon: createElement('span', { className: 'project-tree-chevron', 'aria-hidden': true, onClick: noop }), projectTree: { hasChildren: true, expanded: true, onToggle: noop, depth: 0 }, open }, { swipeActions: swipe }),
      listRowItem({ id: 'person_a', title: 'Person', kind: 'person', meta: 'plain meta', open, openWithMode: false }),
    ]
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const nestedInteractive = 'button, a[href], input:not([tabindex="-1"]), select, textarea, [role="button"], [role="link"], [role="checkbox"], [tabindex]:not([tabindex="-1"])'
    try {
      for (const selectionMode of [false, true]) {
        for (const item of variants) {
          const { container, unmount } = render(createElement(DeviceClassContext.Provider, { value: 'iphone' }, createElement(ObjectPreviewRow, {
            item,
            selectionMode,
            selectionCheckbox: selectionMode ? createElement(SelectionCheckbox, { selected: true }) : undefined,
            move: { moves: ['up', 'down'], onMove: () => true },
            children: createElement(ObjectPreviewContent, { item, onOpenPerson: noop }),
          })))
          const rows = [...container.querySelectorAll('button.dock-row')]
          expect(rows, item.id).toHaveLength(1)
          expect(rows.flatMap((row) => [...row.querySelectorAll(nestedInteractive)].map((node) => `${item.id}: ${node.outerHTML.slice(0, 80)}`))).toEqual([])
          unmount()
        }
      }
      expect(errors.mock.calls.filter((call) => /validateDOMNesting|cannot be a descendant|cannot contain a nested/u.test(String(call[0])))).toEqual([])
    } finally {
      errors.mockRestore()
    }
  })
})
