#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const checkMode = process.argv.includes('--check')
const jsonMode = process.argv.includes('--json')
const includeTests = process.argv.includes('--include-tests')
const root = process.cwd()
const roots = ['src', 'electron', 'scripts'].filter((entry) => existsSync(join(root, entry)))
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'])
const ignoredPathParts = new Set(['node_modules', 'dist', 'out', 'coverage', 'build', '.build', '.codex'])
const includeDedupPending = process.argv.includes('--include-dedup-pending')
const dedupPendingFiles = new Set([
  'electron/main.ts',
  'src/app/AppShellInner.tsx',
  'src/components/ActiveChatPanel.tsx',
  'src/components/ObjectDetailPanel.tsx',
  'src/app/workspaceQueryTools.ts',
])

const writeCallPattern = /\b(?:append|commit|delete|flush|index|move|persist|rename|restore|save|sync|transcribe|update|upsert|write)[A-Za-z0-9_]*\s*\(/u
const ioTargetPattern = /\b(?:api|platformApi|PoutineVault|workspaceApi|window\.poutine|ipcRenderer|ipcMain|fs|db|git|vault|index|store|repository)\b/u
const asyncBoundaryPattern = /\b(?:Promise\.all|Promise\.allSettled)\s*\(/u
const effectAsyncPattern = /\b(?:await|async\s+function|void\s+\(async|void\s+[A-Za-z0-9_]+\(|\.then\s*\(|import\s*\()[\s\S]{0,1800}\b/u
const effectStateSetterPattern = /\bset[A-Z][A-Za-z0-9_]*\s*\(/u
const cancellationPattern = /\b(?:AbortController|abortSignal|cancelled|canceled|disposed|generation|ignore|isMounted|requestId|runId|sequence|version)\b/u
const effectCleanupPattern = /\breturn\s*\(\s*\)\s*=>|\breturn\s+function\b/u

function extname(file) {
  const match = file.match(/[.][^.]+$/u)
  return match ? match[0] : ''
}

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (ignoredPathParts.has(entry)) continue
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      walk(path, files)
    } else if (sourceExtensions.has(extname(entry))) {
      files.push(path)
    }
  }
  return files
}

function lineNumberAt(text, index) {
  let line = 1
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

function lineAt(text, lineNumber) {
  return text.split(/\r?\n/u)[lineNumber - 1]?.trim() ?? ''
}

function windowAround(lines, startIndex, radius) {
  return lines.slice(Math.max(0, startIndex - radius), Math.min(lines.length, startIndex + radius + 1)).join('\n')
}

function statementAround(lines, startIndex) {
  const statement = []
  for (let index = startIndex; index < Math.min(lines.length, startIndex + 12); index += 1) {
    statement.push(lines[index])
    if (lines[index].includes(';')) break
  }
  return statement.join('\n')
}

/** The index just past a comment that starts at `index`, or `index` when there is no comment. */
function pastComment(text, index) {
  if (text.startsWith('//', index)) {
    const newline = text.indexOf('\n', index)
    return newline === -1 ? text.length : newline + 1
  }
  if (text.startsWith('/*', index)) {
    const end = text.indexOf('*/', index + 2)
    return end === -1 ? text.length : end + 2
  }
  return index
}

export function findMatchingBrace(text, openBraceIndex) {
  let depth = 0
  let quote = ''
  let escaped = false
  for (let index = openBraceIndex, step = 1; index < text.length; index += step, step = 1) {
    if (!quote) {
      const afterComment = pastComment(text, index)
      if (afterComment !== index) {
        step += afterComment - index - 1
        continue
      }
    }
    const char = text[index]
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === quote) {
        quote = ''
      }
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

export function useEffectBodies(text) {
  const bodies = []
  for (const match of text.matchAll(/useEffect\s*\(\s*\(\s*\)\s*=>\s*\{/gu)) {
    const start = match.index ?? 0
    const openBrace = text.indexOf('{', start)
    const closeBrace = openBrace >= 0 ? findMatchingBrace(text, openBrace) : -1
    if (openBrace < 0 || closeBrace < 0) continue
    bodies.push({ start, body: text.slice(openBrace + 1, closeBrace) })
  }
  return bodies
}

function addFinding(findings, file, line, rule, message, excerpt) {
  findings.push({
    file: relative(root, file),
    line,
    rule,
    message,
    excerpt: excerpt.trim().slice(0, 280),
  })
}

function auditFile(file) {
  const relativeFile = relative(root, file)
  if (!includeTests && /(?:^|\/)(?:tests|test)\/|[.](?:test|spec)[.]/u.test(relativeFile)) return []
  if (!includeDedupPending && dedupPendingFiles.has(relativeFile)) return []

  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/u)
  const findings = []

  lines.forEach((line, index) => {
    if (asyncBoundaryPattern.test(line)) {
      const context = windowAround(lines, index, 8)
      if (writeCallPattern.test(context) && ioTargetPattern.test(context)) {
        addFinding(
          findings,
          file,
          index + 1,
          'async-boundary-around-io',
          'Review async boundary around persistence/native/IO work for ordering, cancellation, and error handling.',
          line,
        )
      }
    }

    if (/^\s*void\s+/u.test(line) && writeCallPattern.test(line) && ioTargetPattern.test(line)) {
      const statement = statementAround(lines, index)
      if (!/\.catch\s*\(/u.test(statement)) {
        addFinding(
          findings,
          file,
          index + 1,
          'fire-and-forget-io',
          'Fire-and-forget persistence/native/IO work should be intentional and have an explicit error path or lifecycle guard.',
          line,
        )
      }
    }
  })

  for (const effect of useEffectBodies(text)) {
    if (
      effectAsyncPattern.test(effect.body)
      && effectStateSetterPattern.test(effect.body)
      && !cancellationPattern.test(effect.body)
      && !effectCleanupPattern.test(effect.body)
    ) {
      addFinding(
        findings,
        file,
        lineNumberAt(text, effect.start),
        'async-effect-without-visible-cancel-guard',
        'Async React effects that set state should usually have cancellation, generation, abort, or mounted-state guards.',
        lineAt(text, lineNumberAt(text, effect.start)),
      )
    }
  }

  return findings
}

function runningAsScript() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(resolve(entry)).href
}

if (runningAsScript()) {
  const findings = roots.flatMap((entry) => walk(join(root, entry))).flatMap(auditFile)

  if (jsonMode) {
    console.log(JSON.stringify({ findingCount: findings.length, findings }, null, 2))
  } else if (findings.length === 0) {
    console.log('Race-pattern audit: no findings.')
  } else {
    console.log(`Race-pattern audit: ${findings.length} finding(s).`)
    for (const finding of findings) {
      console.log(`${finding.file}:${finding.line} ${finding.rule} - ${finding.message}`)
      console.log(`  ${finding.excerpt}`)
    }
  }

  if (checkMode && findings.length > 0) process.exitCode = 1
}
