import { splitLines } from '../../lib/splitLines.mjs'
// Moves production Swift `.write(to:)` and `createFile(atPath:)` calls onto VaultFileAccess.
// Run once from the repo root: node scripts/dev/codemods/54-vault-file-access.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { walkRepoFiles } from '../../lib/scanExcludes.mjs'

const root = process.cwd()
const owner = 'swift/PoutineFileProtection/Sources/PoutineFileProtection/VaultFileAccess.swift'

function splitArgs(source) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of source) {
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else current += char
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function expressionStart(line, dot) {
  let depth = 0
  let index = dot - 1
  while (index >= 0) {
    const char = line[index]
    if (char === ')') depth += 1
    else if (char === '(') {
      if (depth === 0) break
      depth -= 1
    } else if (depth === 0 && /\s/u.test(char)) break
    index -= 1
  }
  return index + 1
}

function callEnd(line, open) {
  let depth = 0
  for (let index = open; index < line.length; index += 1) {
    if (line[index] === '(') depth += 1
    else if (line[index] === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function transformWrite(line) {
  const key = '.write(to:'
  const at = line.indexOf(key)
  if (at < 0) return line
  const comment = line.indexOf('//')
  if (comment >= 0 && at > comment) return line
  const open = line.indexOf('(', at)
  const end = callEnd(line, open)
  if (open < 0 || end < 0) return line
  const start = expressionStart(line, at)
  const expr = line.slice(start, at).trim()
  if (!expr || expr.endsWith('VaultFileAccess')) return line
  const args = splitArgs(line.slice(open + 1, end))
  const to = args.find((arg) => arg.startsWith('to:'))
  if (!to) return line
  const dest = to.slice(3).trim()
  const options = args.find((arg) => arg.startsWith('options:'))
  const encoding = args.find((arg) => arg.startsWith('encoding:'))
  const atomically = args.some((arg) => arg.startsWith('atomically:'))
  let call
  if (atomically) {
    const encodingValue = encoding?.slice('encoding:'.length).trim()
    call = encodingValue && encodingValue !== '.utf8'
      ? `VaultFileAccess.replace(${expr}, at: ${dest}, encoding: ${encodingValue})`
      : `VaultFileAccess.replace(${expr}, at: ${dest})`
  } else if (!options) {
    call = `VaultFileAccess.replace(${expr}, at: ${dest}, options: [])`
  } else {
    const value = options.slice('options:'.length).trim()
    call = value === '.atomic' || value === '[.atomic]'
      ? `VaultFileAccess.replace(${expr}, at: ${dest})`
      : `VaultFileAccess.replace(${expr}, at: ${dest}, options: ${value})`
  }
  return `${line.slice(0, start)}${call}${line.slice(end + 1)}`
}

function transformCreate(line) {
  const key = 'createFile(atPath:'
  const at = line.indexOf(key)
  if (at < 0) return line
  const comment = line.indexOf('//')
  if (comment >= 0 && at > comment) return line
  let dot = at - 1
  while (dot >= 0 && /\s/u.test(line[dot])) dot -= 1
  if (line[dot] !== '.') return line
  const start = expressionStart(line, dot)
  const receiver = line.slice(start, dot).trim()
  if (receiver === 'VaultFileAccess') return line
  const open = line.indexOf('(', at)
  const end = callEnd(line, open)
  if (open < 0 || end < 0) return line
  const named = {}
  for (const arg of splitArgs(line.slice(open + 1, end))) {
    const split = arg.indexOf(':')
    if (split < 0) continue
    named[arg.slice(0, split).trim()] = arg.slice(split + 1).trim()
  }
  if (!named.atPath) return line
  let call = `VaultFileAccess.createFile(atPath: ${named.atPath}`
  if (named.contents !== undefined) call += `, contents: ${named.contents}`
  if (named.attributes !== undefined) call += `, attributes: ${named.attributes}`
  if (receiver !== 'FileManager.default') call += `, fileManager: ${receiver}`
  call += ')'
  return `${line.slice(0, start)}${call}${line.slice(end + 1)}`
}

function transformLine(line) {
  let next = line
  if (next.includes('.write(to:')) next = transformWrite(next)
  if (next.includes('createFile(atPath:')) next = transformCreate(next)
  return next
}

function ensureImport(text, rel, moduleName) {
  if (new RegExp(`^import ${moduleName}$`, 'm').test(text)) return text
  const lines = splitLines(text)
  let lastImport = -1
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.startsWith('import ')) {
      lastImport = index
      continue
    }
    if (line.trim() === '' || line.startsWith('//') || line.startsWith('/*') || line.startsWith(' *') || line.startsWith('#if') || line.startsWith('#else') || line.startsWith('#endif')) continue
    break
  }
  const row = `import ${moduleName}`
  if (lastImport >= 0) lines.splice(lastImport + 1, 0, row)
  else lines.unshift(row)
  return lines.join('\n')
}

function selfCheck() {
  const cases = [
    ['try data.write(to: url, options: .atomic)', 'try VaultFileAccess.replace(data, at: url)'],
    ['try encoder.encode(self).write(to: url, options: .atomic)', 'try VaultFileAccess.replace(encoder.encode(self), at: url)'],
    ['try? JSONEncoder().encode(entries).write(to: fileURL, options: .atomic)', 'try? VaultFileAccess.replace(JSONEncoder().encode(entries), at: fileURL)'],
    ['try data.write(to: fileURL, options: VaultFileProtection.atomicWriteOptions)', 'try VaultFileAccess.replace(data, at: fileURL, options: VaultFileProtection.atomicWriteOptions)'],
    ['try Data("x".utf8).write(to: file)', 'try VaultFileAccess.replace(Data("x".utf8), at: file, options: [])'],
    ['try text.write(to: url, atomically: true, encoding: .utf8)', 'try VaultFileAccess.replace(text, at: url)'],
    ['guard fileManager.createFile(atPath: url.path, contents: nil, attributes: nil) else {', 'guard VaultFileAccess.createFile(atPath: url.path, contents: nil, attributes: nil, fileManager: fileManager) else {'],
    ['guard FileManager.default.createFile(atPath: url.path, contents: nil) else {', 'guard VaultFileAccess.createFile(atPath: url.path, contents: nil) else {'],
    ['try Data(("[safe]\\n" + entries.joined()).utf8).write(to: folder.appendingPathComponent("config"), options: [.atomic])', 'try VaultFileAccess.replace(Data(("[safe]\\n" + entries.joined()).utf8), at: folder.appendingPathComponent("config"))'],
  ]
  const failures = cases.filter(([input, expected]) => transformLine(input) !== expected)
  if (failures.length > 0) {
    for (const [input, expected] of failures) console.error(`SELF\n in ${input}\n got ${transformLine(input)}\n want ${expected}`)
    process.exit(1)
  }
}

function isSkipped(rel) {
  return rel === owner || /(?:^|\/)Tests?\//u.test(rel) || /UITests?\//u.test(rel) || rel.endsWith('Tests.swift')
}

selfCheck()
const changed = []
for (const file of walkRepoFiles(root, ['.'], { extensions: new Set(['.swift']) })) {
  if (isSkipped(file.rel)) continue
  const original = readFileSync(file.path, 'utf8')
  let text = splitLines(original).map(transformLine).join('\n')
  const usesOwner = text.includes('VaultFileAccess')
  const inOwnerModule = file.rel.includes('Sources/PoutineFileProtection/')
  if (usesOwner && !inOwnerModule) text = ensureImport(text, file.rel, 'PoutineFileProtection')
  const inSyncCore = file.rel.startsWith('swift/PoutineSyncCore/Sources/PoutineSyncCore/')
  if (inSyncCore && /\b(?:UtcTimestamp|GitTime|OsTime)\b/u.test(text)) text = ensureImport(text, file.rel, 'PoutineLogging')
  if (text !== original) {
    writeFileSync(file.path, text)
    changed.push(file.rel)
  }
}
console.log(`codemod updated ${changed.length} files`)
