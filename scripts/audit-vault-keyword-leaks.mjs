#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { escapeRegExp } from '../src/domain/regExpEscape.ts'

const defaultVaultPath = path.join(process.env.HOME ?? '.', 'Documents', 'PoutineVaults', 'VaultBeta')
const repoRoot = process.cwd()
const execFileAsync = promisify(execFile)
const args = new Set(process.argv.slice(2))
const vaultPathArg = process.argv.find((arg) => arg.startsWith('--vault='))
const vaultPath = vaultPathArg ? vaultPathArg.slice('--vault='.length) : defaultVaultPath
const json = args.has('--json')

const ignoredRepoDirs = new Set([
  '.git',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'playwright-report',
  'test-results',
])

const ignoredRepoPathParts = [
  'ios/App/App/App/public',
  'mac/BluetoothSyncHelper/.build',
]

const ignoredRepoFiles = new Set([
  'config/allowed-fixture-terms.json',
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

const ignoredVaultDirs = new Set(['.git', '.poutine'])
const ignoredVaultProjectNames = new Set([
  'AI',
  'Home',
  'Inbox',
  'Team',
])

const ignoredVaultObjectIds = new Set([
  'project_home',
  'project_inbox',
  'project_team',
])

const ignoredVaultNameTokens = new Set([
  'Day',
  'Dev',
  'Sw',
])

function parseTomlString(raw, key) {
  const match = raw.match(new RegExp(`^${escapeRegExp(key)}\\s*=\\s*"([^"]*)"`, 'mu'))
  return match?.[1] ?? ''
}

function splitNameTokens(value) {
  return value
    .split(/[^A-Za-z0-9]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
}

async function listFiles(root, options = {}) {
  const result = []
  async function visit(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      const relative = path.relative(root, fullPath)
      if (entry.isDirectory()) {
        if (options.ignoredDirs?.has(entry.name)) continue
        if (options.ignoredPathParts?.some((part) => relative.includes(part))) continue
        await visit(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      if (options.extensions && !options.extensions.has(path.extname(entry.name))) continue
      result.push(fullPath)
    }
  }
  await visit(root)
  return result
}

async function extractKeywordsFromVault(root) {
  const keywords = new Map()
  const files = await listFiles(root, { ignoredDirs: ignoredVaultDirs, extensions: new Set(['.toml']) })
  for (const file of files) {
    const relative = path.relative(root, file)
    const raw = await fs.readFile(file, 'utf8')
    const id = parseTomlString(raw, 'id')
    const kind = relative.split(path.sep)[0]
    const put = (keyword, source, category) => {
      const trimmed = keyword.trim()
      if (!trimmed) return
      if (trimmed.length < 2 && category !== 'object-id') return
      if (category === 'object-id' && ignoredVaultObjectIds.has(trimmed)) return
      if (kind === 'project' && category !== 'object-id' && ignoredVaultProjectNames.has(trimmed)) return
      if (category.endsWith('-token') && ignoredVaultNameTokens.has(trimmed)) return
      const current = keywords.get(trimmed) ?? { keyword: trimmed, category, sources: [] }
      current.sources.push(source)
      keywords.set(trimmed, current)
    }
    const add = (keyword, source, category) => {
      put(keyword, source, category)
      if (category === 'object-id') return
      if (!category.startsWith('person-')) return
      const lower = keyword.trim().toLowerCase()
      if (lower && lower !== keyword.trim()) put(lower, source, `${category}-lower`)
    }
    if (id) add(id, relative, 'object-id')
    if (kind === 'person') {
      const firstName = parseTomlString(raw, 'firstName')
      const lastName = parseTomlString(raw, 'lastName')
      add(firstName, relative, 'person-name')
      if (lastName.length > 1) add(lastName, relative, 'person-name')
      const fullName = [firstName, lastName].filter(Boolean).join(' ')
      if (fullName.includes(' ')) add(fullName, relative, 'person-name')
      for (const token of splitNameTokens(fullName)) add(token, relative, 'person-token')
    }
    if (kind === 'project') {
      const name = parseTomlString(raw, 'name')
      add(name, relative, 'project-name')
      for (const token of splitNameTokens(name)) {
        if (!ignoredVaultProjectNames.has(token)) add(token, relative, 'project-token')
      }
    }
  }
  return [...keywords.values()].sort((a, b) => a.keyword.localeCompare(b.keyword))
}

async function scanRepo(keywords) {
  const keywordByValue = new Map(keywords.map((keyword) => [keyword.keyword, keyword]))
  const alternatives = keywords
    .map((keyword) => keyword.keyword)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
  const keywordPattern = new RegExp(`(?<![A-Za-z0-9])(?:${alternatives.join('|')})(?![A-Za-z0-9])`, 'gu')
  const { stdout } = await execFileAsync('git', ['ls-files'], { cwd: repoRoot, maxBuffer: 1024 * 1024 * 20 })
  const files = splitLines(stdout
    )
    .filter(Boolean)
    .filter((relative) => repoExtensions.has(path.extname(relative)))
    .filter((relative) => !ignoredRepoFiles.has(relative))
    .filter((relative) => !ignoredRepoPathParts.some((part) => relative.includes(part)))
    .filter((relative) => !relative.split('/').some((part) => ignoredRepoDirs.has(part)))
    .map((relative) => path.join(repoRoot, relative))
  const matches = []
  for (const file of files) {
    const relative = path.relative(repoRoot, file)
    if (relative === 'scripts/audit-vault-keyword-leaks.mjs') continue
    const raw = await fs.readFile(file, 'utf8')
    const lines = raw.split(/\r?\n/u)
    for (let index = 0; index < lines.length; index += 1) {
      const seenOnLine = new Set()
      for (const match of lines[index].matchAll(keywordPattern)) {
        const value = match[0]
        if (seenOnLine.has(value)) continue
        seenOnLine.add(value)
        const keyword = keywordByValue.get(value)
        if (!keyword) continue
        matches.push({
          keyword: keyword.keyword,
          category: keyword.category,
          file: relative,
          line: index + 1,
          text: lines[index].trim(),
        })
      }
    }
  }
  return matches
}

async function main() {
  const keywords = await extractKeywordsFromVault(vaultPath)
  const matches = await scanRepo(keywords)

  if (json) {
    console.log(JSON.stringify({ vaultPath, keywordCount: keywords.length, keywords, matchCount: matches.length, matches }, null, 2))
  } else {
    console.log(`Vault: ${vaultPath}`)
    console.log(`Keywords: ${keywords.length}`)
    console.log(`Matches: ${matches.length}`)
    for (const match of matches) {
      console.log(`${match.file}:${match.line}: ${match.keyword} [${match.category}] ${match.text}`)
    }
  }

  if (args.has('--check') && matches.length > 0) process.exit(1)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
