#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
import { execFileSync } from 'node:child_process'
import { gitBin } from './lib/gitBin.mjs'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const mode = process.argv.includes('--check-final') ? 'final' : process.argv.includes('--check') ? 'check' : 'audit'

const baseline = 0

// Every app-owned Swift source root: the app, its extensions (share, Safari, widgets,
// App Intents), the Watch app and every Swift package's Sources.
const roots = [
  'ios/App/App/App',
  'ios/PoutineMobileCore/Sources',
  'ios/PoutinePlugins/Sources',
  'ios/PoutineSpeechCore/Sources',
  'ios/PoutineListeningCore/Sources',
  'ios/PoutineWatchCore/Sources',
  'ios/WatchQuickCapture',
  'ios/CaptureIntents',
  'ios/PoutineWidgets',
  'ios/ShareExtension',
  'ios/SafariExtension',
  'mac/BluetoothSyncHelper/Sources',
  'mac/ShareExtension',
  'mac/SandboxHelper/Sources',
  'swift/PoutineSyncCore/Sources',
  'swift/PoutineGitCore/Sources',
  'swift/PoutineIndexCore/Sources',
  'swift/PoutineFileProtection/Sources',
  'swift/PoutinePermissionWords/Sources',
  'swift/PoutineRegistry/Sources',
]

const ignoredPathParts = [
  '/DerivedData/',
  '/.build/',
]

const forbidden = [
  { label: 'NSLog', pattern: /\bNSLog\s*\(/g },
  { label: 'print', pattern: /\bprint\s*\(/g },
  { label: 'debugPrint', pattern: /\bdebugPrint\s*\(/g },
  { label: 'dump', pattern: /\bdump\s*\(/g },
  { label: 'os_log', pattern: /\bos_log\s*\(/g },
  { label: 'fputs', pattern: /\bfputs\s*\(/g },
  { label: 'Logger', pattern: /\bLogger\s*\(/g },
]

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    // ignoredPathParts are POSIX. join() uses backslashes on Windows, including .build checkouts.
    if (ignoredPathParts.some((part) => path.replace(/\\/gu, '/').includes(part))) continue
    const stat = statSync(path)
    if (stat.isDirectory()) {
      walk(path, files)
      continue
    }
    if (path.endsWith('.swift')) files.push(path)
  }
  return files
}

function stripComments(source) {
  let output = ''
  let i = 0
  let inLineComment = false
  let blockDepth = 0
  let inString = false
  let stringDelimiterCount = 0

  while (i < source.length) {
    const char = source[i]
    const next = source[i + 1]

    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false
        output += '\n'
      } else {
        output += ' '
      }
      i += 1
      continue
    }

    if (blockDepth > 0) {
      if (char === '/' && next === '*') {
        blockDepth += 1
        output += '  '
        i += 2
        continue
      }
      if (char === '*' && next === '/') {
        blockDepth -= 1
        output += '  '
        i += 2
        continue
      }
      output += char === '\n' ? '\n' : ' '
      i += 1
      continue
    }

    if (!inString && char === '/' && next === '/') {
      inLineComment = true
      output += '  '
      i += 2
      continue
    }
    if (!inString && char === '/' && next === '*') {
      blockDepth = 1
      output += '  '
      i += 2
      continue
    }

    if (char === '"') {
      const triple = source.slice(i, i + 3) === '"""'
      if (!inString) {
        inString = true
        stringDelimiterCount = triple ? 3 : 1
        output += triple ? '"""' : '"'
        i += stringDelimiterCount
        continue
      }
      const delimiter = stringDelimiterCount === 3 ? '"""' : '"'
      if (source.slice(i, i + stringDelimiterCount) === delimiter) {
        inString = false
        output += delimiter
        i += stringDelimiterCount
        continue
      }
    }

    output += char
    i += 1
  }

  return output
}

function lineAndText(source, index) {
  const before = source.slice(0, index)
  const line = splitLines(before).length
  const lineStart = source.lastIndexOf('\n', index) + 1
  const lineEnd = source.indexOf('\n', index)
  return {
    line,
    text: source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd).trim(),
  }
}

function isAllowed(normalized, label, text) {
  if (normalized === 'swift/PoutineSyncCore/Sources/PoutineLoggingOSLog/PoutineOSLogBackend.swift' && label === 'Logger') return true
  if (normalized === 'mac/BluetoothSyncHelper/Sources/PoutineLanSyncHelper/main.swift' && label === 'print') {
    return text === 'print(line)' || text === 'print(fallback)'
  }
  return false
}

// Every tracked app Swift source must sit under a root above, so a new package or extension
// can't ship unaudited logging (SEC-4). Tests, manifests and Capacitor's generated SPM shim
// are not app sources. Nor are the script fixtures (the mutation checker's Swift package).
const unaudited = [
  ...splitLines(execFileSync(gitBin, ['ls-files', '*.swift'], { encoding: 'utf8' })),
  ...splitLines(execFileSync(gitBin, ['ls-files', '--others', '--exclude-standard', '*.swift'], { encoding: 'utf8' })),
]
  .filter((file) => file && existsSync(file) && !/(^|\/)(Tests|UITests|[A-Za-z]+UITests)\//u.test(file) && !file.endsWith('/Package.swift') && !file.startsWith('ios/App/App/CapApp-SPM/') && !file.startsWith('scripts/lib/fixtures/'))
  .filter((file) => !roots.some((root) => file.startsWith(`${root}/`)))
if (unaudited.length > 0) {
  console.error(`Native Swift logging audit: Swift sources outside every audited root (add their root to scripts/audit-native-swift-logging.mjs):\n${unaudited.map((file) => `- ${file}`).join('\n')}`)
  process.exit(1)
}

const violations = []
for (const root of roots) {
  for (const file of walk(root)) {
    const normalized = relative(process.cwd(), file).replace(/\\/gu, '/')
    const source = stripComments(readFileSync(file, 'utf8'))
    for (const rule of forbidden) {
      rule.pattern.lastIndex = 0
      for (const match of source.matchAll(rule.pattern)) {
        const { line, text } = lineAndText(source, match.index ?? 0)
        if (isAllowed(normalized, rule.label, text)) continue
        violations.push({ file: normalized, line, label: rule.label, text })
      }
    }
  }
}

if (violations.length > 0) {
  console.log(`Native Swift logging audit found ${violations.length} unapproved raw logging call(s).`)
  for (const violation of violations) {
    console.log(`- ${violation.file}:${violation.line} ${violation.label}: ${violation.text}`)
  }
} else {
  console.log('Native Swift logging audit passed with zero unapproved raw logging calls.')
}

if (mode === 'final' && violations.length > 0) {
  process.exit(1)
}

if (mode === 'check' && violations.length > baseline) {
  console.error(`Native Swift logging audit exceeds baseline: ${violations.length} > ${baseline}`)
  process.exit(1)
}
