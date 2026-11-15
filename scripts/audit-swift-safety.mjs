#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
import { spawnSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'

const repoRoot = process.cwd()

function listedSwift(args) {
  const filesResult = spawnSync(gitBin, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (filesResult.status !== 0) {
    if (filesResult.stderr) process.stderr.write(filesResult.stderr)
    process.exit(filesResult.status ?? 1)
  }
  return splitLines(filesResult.stdout)
}

const swiftFiles = [...listedSwift(['ls-files', '*.swift']), ...listedSwift(['ls-files', '--others', '--exclude-standard', '*.swift'])]
  .map((file) => file.trim())
  .filter(Boolean)
  // A move leaves the old path in the index until it is committed.
  .filter((file) => existsSync(file))

const findings = []

const addFinding = (file, line, rule, message) => {
  findings.push({ file, line, rule, message })
}

const hasUnavailableAnnotation = (lines, index) => {
  for (let cursor = index - 1; cursor >= Math.max(0, index - 3); cursor -= 1) {
    const line = lines[cursor]
    if (line.includes('@available') && line.includes('unavailable')) return true
    if (line.trim() && !line.trim().startsWith('//')) break
  }
  return false
}

const forceUnwrapPattern = /(?:\)|\]|\}|[A-Za-z0-9_"])!(?!=)/u
const declarationPattern = /^\s*(?:private\s+|public\s+|internal\s+|fileprivate\s+|weak\s+|unowned\s+|static\s+|final\s+|lazy\s+|override\s+)*\b(?:var|let)\b/u

const stripStringLiteralContents = (line) =>
  line.replace(/"([^"\\]|\\.)*"/gu, '""')

for (const file of swiftFiles) {
  const text = readFileSync(file, 'utf8')
  const lines = splitLines(text)

  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//')) return
    const code = stripStringLiteralContents(line)
    if (code.includes('try!')) {
      addFinding(file, index + 1, 'force_try', 'Force try is not allowed.')
    }
    if (code.includes('as!')) {
      addFinding(file, index + 1, 'force_cast', 'Force cast is not allowed.')
    }
    const firstBang = code.indexOf('!')
    const declarationBeforeBang = firstBang >= 0 ? code.slice(0, firstBang) : code
    const isImplicitlyUnwrappedDeclaration =
      declarationPattern.test(code)
      && declarationBeforeBang.includes(':')
      && !declarationBeforeBang.includes('=')
    if (!isImplicitlyUnwrappedDeclaration && forceUnwrapPattern.test(code)) {
      addFinding(file, index + 1, 'force_unwrapping', 'Force unwrap is not allowed.')
    }
    if (/\.sorted(?:\s*\([^)]*\))?\s*\.\s*(?:first|last)\b/u.test(code)) {
      addFinding(file, index + 1, 'sorted_first_last', 'Use min/max instead of sorted().first/last.')
    }
    if (code.includes('required init?(coder:') && !hasUnavailableAnnotation(lines, index)) {
      const body = lines.slice(index, Math.min(lines.length, index + 6)).join('\n')
      if (body.includes('fatalError(')) {
        addFinding(file, index + 1, 'unavailable_function', 'Unimplemented init(coder:) must be marked unavailable.')
      }
    }
  })
}

if (findings.length > 0) {
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: error: ${finding.message} (${finding.rule})`)
  }
  process.exit(1)
}
