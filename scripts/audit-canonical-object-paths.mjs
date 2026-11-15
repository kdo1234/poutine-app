#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isScanExcluded } from './lib/scanExcludes.mjs'

const repoRoot = process.cwd()
const execFileAsync = promisify(execFile)
const args = new Set(process.argv.slice(2))
const json = args.has('--json')
const check = args.has('--check')
// Tests and docs stay out of paths:check. The S19 triage scanned them on purpose:
// 493 findings, all legacy plural folders or old id prefixes in fixtures, Swift and iOS tests, and
// docs. The production tree was clean. Cleaning the fixtures is separate work, so the flags stay opt-in.
const includeTests = args.has('--include-tests')
const includeDocs = args.has('--include-docs')

const ignoredRepoFiles = new Set([
  'package-lock.json',
])

const repoExtensions = new Set([
  '.cjs',
  '.css',
  '.html',
  '.json',
  '.jsonl',
  '.md',
  '.mjs',
  '.plist',
  '.sh',
  '.swift',
  '.toml',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
])

const scannedRoots = [
  'electron',
  'ios/PoutineMobileCore',
  'ios/PoutinePlugins',
  'mac',
  'scripts',
  'shared',
  'src',
  'swift',
]

const rootConfigFiles = new Set([
  'capacitor.config.json',
  'electron-builder.yml',
  'eslint.config.js',
  'knip.json',
  'package.json',
  'playwright.config.ts',
  'tsconfig.app.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'vite.config.ts',
  'vite.mobile.config.ts',
  'vitest.config.ts',
  'vitest.perf.config.ts',
])

const restoreFreshAllowlist = new Map([
  ['shared/restore-contract.json', 'fresh restore canonicalization contract'],
  ['src/domain/restoreContract.generated.ts', 'generated fresh restore canonicalization contract'],
  ['swift/PoutineGitCore/Sources/PoutineGitCore/RestoreContract.generated.swift', 'generated native fresh restore canonicalization contract'],
  ['scripts/generate-restore-contract.mjs', 'fresh restore canonicalization generator'],
])

// A bundled model's chat template is the model's own text: its template variables are not
// object ids.
const thirdPartyTextAllowlist = new Map([
  ['src/config/onDeviceModelCatalog.json', 'bundled model chat templates (the model vendor\'s text)'],
])

// The merge proof snapshot is generated and records every kind's real field keys, one of them the
// word the rule below flags.
const generatedContractAllowlist = new Map([
  ['shared/contracts/merge/policy-snapshot.json', 'generated merge proof snapshot; records the real field keys'],
  ['shared/contracts/merge/cases.json', "merge vectors; the study kind's real field key is the flagged word"],
])

const markdownHeadingIdAllowlist = new Map([
  ['src/components/MarkdownBodyEditor.tsx', 'markdown heading id generation'],
])

const nativePaperRowAllowlist = new Map([
  ['ios/PoutineMobileCore/Sources/PoutineMobileCore/DigitalPaperPage.swift', 'native paper row identifier terminology'],
])

// Learn's study kind has a genuine concept-name field (title slugification, not
// an object id); the same list feeds src/tests/object-id-canonicalization-guards.test.ts.
// Each kind's vault folder is its kind id (kind descriptors, kinds/<kind>.kind.toml); chats live in chat/.
const canonicalObjectDirectories = [
  ...(await fs.readdir(path.join(repoRoot, 'kinds'))).filter((name) => name.endsWith('.kind.toml')).map((name) => `${name.slice(0, -'.kind.toml'.length)}/`).sort(),
  'chat/',
]
const learnConceptTerminology = JSON.parse(await fs.readFile(path.join(repoRoot, 'scripts/learn-concept-terminology-allowlist.json'), 'utf8'))
const thirdPartyIdTerminology = JSON.parse(await fs.readFile(path.join(repoRoot, 'scripts/third-party-id-terminology-allowlist.json'), 'utf8'))
const thirdPartyIdTerminologyAllowlist = new Map(thirdPartyIdTerminology.files.map((file) => [file, 'Third-party JSON field name']))
const learnConceptTerminologyAllowlist = new Map(learnConceptTerminology.files.map((file) => [file, 'Learn concept name (study kind field)']))

/**
 * A plural path segment inside a URL (`https://host/papers/...`) or an HTTP API
 * route names a remote resource, not a vault object directory: `/api/projects/:key` (the
 * mock tracker's REST shape), a versioned `/api/1.0/tasks/:gid` (Asana) or `/api/v4/projects/:id`
 * (GitLab), a path under an API base (`${api}/projects/...`), and a route after its HTTP
 * method (`GET /projects/:id/issues`).
 */
export function inUrlOrApiRoute(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1
  const before = text.slice(lineStart, index)
  const token = before.split(/[\s"'`(<]/u).at(-1) ?? ''
  return token.includes('://')
    || /(?:^|\/)api\/(?:v?\d+(?:\.\d+)*\/)?$/u.test(token)
    || /^\$\{\w*(?:api|Api|API)\w*\}\/$/u.test(token)
    || /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/$/u.test(before)
}

const selfAllowlist = new Set([
  'scripts/audit-canonical-object-paths.mjs',
])

const rules = [
  {
    id: 'legacy-object-id-prefix',
    pattern: /\b(?:proj|trans|doc|page)_[A-Za-z0-9_-]+/gu,
    message: 'Use canonical object ids such as project_*, transcript_*, document_*, and paper_*.',
    allow: new Map([...restoreFreshAllowlist, ...thirdPartyTextAllowlist]),
  },
  {
    id: 'legacy-chat-file-prefix',
    pattern: /\bchats_[A-Za-z0-9_-]+/gu,
    message: 'Use canonical chat file stems such as chat_260621_093526_0a0a.',
    allow: restoreFreshAllowlist,
  },
  {
    id: 'legacy-object-directory',
    pattern: /\b(?:people|persons|projects|tasks|notes|transcripts|documents|papers|pages|chats)\//gu,
    message: `Use singular canonical object directories: ${canonicalObjectDirectories.join(', ')}.`,
    allow: restoreFreshAllowlist,
    ignoreMatch: inUrlOrApiRoute,
  },
  {
    id: 'deprecated-id-terminology',
    pattern: new RegExp(`\\b${['sl', 'ug'].join('')}\\b`, 'giu'),
    message: `Use id terminology unless this is URL/markdown ${['sl', 'ug'].join('')}ification or third-party terminology.`,
    allow: new Map([
      ...markdownHeadingIdAllowlist,
      ...generatedContractAllowlist,
      ...nativePaperRowAllowlist,
      ...learnConceptTerminologyAllowlist,
      ...thirdPartyIdTerminologyAllowlist,
    ]),
  },
]

function isTestFile(relative) {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(relative)
    || relative.includes('/Tests/')
    || relative.includes('/__tests__/')
    || relative.startsWith('src/tests/')
}

function isGeneratedFile(relative) {
  return relative.endsWith('.generated.ts') || relative.endsWith('.generated.swift')
}

/** Whether paths:check reads `relative`. Tests and docs are included only when the flag says so. */
export function includedInPathScan(relative, options = {}) {
  const tests = options.includeTests === true
  const docs = options.includeDocs === true
  if (ignoredRepoFiles.has(relative)) return false
  if (isScanExcluded(relative)) return false
  if (!repoExtensions.has(path.extname(relative))) return false
  if (selfAllowlist.has(relative)) return false
  if (!docs && relative.startsWith('docs/')) return false
  if (!tests && isTestFile(relative)) return false
  if (isGeneratedFile(relative) && !restoreFreshAllowlist.has(relative)) return false
  if (docs && relative.startsWith('docs/')) return true
  return scannedRoots.some((root) => relative === root || relative.startsWith(`${root}/`))
    || rootConfigFiles.has(relative)
}

function shouldScan(relative) {
  return includedInPathScan(relative, { includeTests, includeDocs })
}

function lineAndColumnForIndex(text, index) {
  const before = text.slice(0, index)
  const lines = before.split(/\r?\n/u)
  return {
    line: lines.length,
    column: (lines.at(-1)?.length ?? 0) + 1,
  }
}

async function trackedFiles() {
  const { stdout } = await execFileAsync('git', ['ls-files'], { cwd: repoRoot, maxBuffer: 1024 * 1024 * 20 })
  return splitLines(stdout
    )
    .filter(Boolean)
    .filter(shouldScan)
}

function allowedReason(rule, relative) {
  return rule.allow?.get(relative) ?? null
}

// The Learn pack's course text quotes a real library API (PLAN.md §21): LangChain's Document
// content attribute, which is not an old object path. Only that exact name is blanked in the
// generated pack before scanning (same rule as src/tests/object-id-canonicalization-guards.test.ts).
// The name is assembled so this audit script doesn't itself contain the legacy prefix form.
const langChainDocumentContent = new RegExp(`\\b${['page', 'content'].join('_')}\\b`, 'gu')
function learnPackText(relative, text) {
  return relative === 'src/learn/pack/learnPack.generated.json' ? text.replace(langChainDocumentContent, '') : text
}

/** The findings in one repo file's text (`relative` picks its allowlists). */
export function scanText(relative, rawText) {
  const text = learnPackText(relative, rawText)
  const findings = []
  for (const rule of rules) {
    const reason = allowedReason(rule, relative)
    for (const match of text.matchAll(rule.pattern)) {
      if (reason) continue
      if (rule.ignoreMatch?.(text, match.index ?? 0)) continue
      const location = lineAndColumnForIndex(text, match.index ?? 0)
      const lineText = text.split(/\r?\n/u)[location.line - 1]?.trim() ?? ''
      findings.push({
        rule: rule.id,
        message: rule.message,
        value: match[0],
        file: relative,
        line: location.line,
        column: location.column,
        text: lineText,
      })
    }
  }
  return findings
}

async function scanFile(relative) {
  return scanText(relative, await fs.readFile(path.join(repoRoot, relative), 'utf8'))
}

async function main() {
  const files = await trackedFiles()
  const findings = (await Promise.all(files.map(scanFile))).flat()

  if (json) {
    console.log(JSON.stringify({
      scannedFileCount: files.length,
      findingCount: findings.length,
      includeTests,
      includeDocs,
      findings,
    }, null, 2))
  } else {
    console.log(`Scanned files: ${files.length}`)
    console.log(`Findings: ${findings.length}`)
    if (!includeTests) console.log('Tests: skipped by default; pass --include-tests for fixture cleanup audits.')
    if (!includeDocs) console.log('Docs: skipped by default; pass --include-docs for documentation cleanup audits.')
    for (const finding of findings) {
      console.log(`${finding.file}:${finding.line}:${finding.column}: ${finding.rule}: ${finding.value}`)
      console.log(`  ${finding.message}`)
      console.log(`  ${finding.text}`)
    }
  }

  if (check && findings.length > 0) process.exit(1)
}

if (import.meta.main) await main()
