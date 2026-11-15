#!/usr/bin/env node
/**
 * Item 58 (W6b): the error classes no code tells apart become plain Errors. Each listed class's
 * declaration (and the doc comment right above it) goes, and every `new Name(args)` in production
 * code becomes `new Error(<the message its constructor built>)`: the `super(...)` argument with
 * the constructor's parameter names replaced by the call's arguments. Imports of a deleted name
 * are dropped. Tests are left alone (they assert on the message by hand).
 *
 *   node scripts/dev/codemods/58-w6b-error-classes.mjs           # dry run
 *   node scripts/dev/codemods/58-w6b-error-classes.mjs --write
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { replaceTail, trailingDocCommentStart } from '../../lib/textTails.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** Class -> its file and the production files that construct it. */
const targets = {
  ClipOwnerError: ['electron/browserClipPeople.ts'],
  NoteExportFailedError: ['electron/noteExport.ts'],
  UntrustedIpcSenderError: ['electron/trustedIpc.ts'],
  ModelTooLargeError: ['src/app/defaultModelPolicy.ts'],
  VaultNotMountedError: ['src/app/vaultBackgroundPorts.ts'],
  CardReviewLogUnreadableError: ['src/domain/cardReviewLog.ts'],
  RateLimitedError: ['src/domain/httpRetry.ts'],
  ReferenceIntegrityError: ['src/domain/referenceIntegrity.ts'],
  ConceptMarkdownError: ['src/learn/domain/conceptMarkdown.ts'],
  PartialRowRecordSaveError: ['src/services/readModel/partialRowRecords.ts'],
  VaultFileChangedError: ['src/services/vaultFileJobs.ts'],
  VaultSettingsInvalidError: ['src/services/vaultSettings.ts'],
}

/** The index of the parenthesis closing the one at `open`, skipping strings and template literals. */
function closingParen(text, open) {
  let depth = 0
  for (let index = open, step = 1; index < text.length; index += step, step = 1) {
    const char = text[index]
    if (char === '\'' || char === '"' || char === '`') {
      let cursor = index + 1
      while (cursor < text.length && text[cursor] !== char) {
        if (text[cursor] === '\\') cursor += 2
        else if (char === '`' && text[cursor] === '$' && text[cursor + 1] === '{') cursor = closingBrace(text, cursor + 1) + 1
        else cursor += 1
      }
      step += cursor - index
      continue
    }
    if (char === '(') depth++
    if (char === ')' && --depth === 0) return index
  }
  throw new Error(`unbalanced parenthesis at ${open}`)
}

function closingBrace(text, open) {
  let depth = 0
  for (let index = open, step = 1; index < text.length; index += step, step = 1) {
    const char = text[index]
    if (char === '`') {
      let cursor = index + 1
      while (cursor < text.length && text[cursor] !== '`') {
        if (text[cursor] === '$' && text[cursor + 1] === '{') cursor = closingBrace(text, cursor + 1) + 1
        else cursor += 1
      }
      step += cursor - index
      continue
    }
    if (char === '{') depth++
    if (char === '}' && --depth === 0) return index
  }
  throw new Error(`unbalanced brace at ${open}`)
}

/** Top-level comma-separated arguments of the call text between the parentheses. */
function splitArgs(text) {
  const args = []
  let depth = 0
  let start = 0
  for (let index = 0, step = 1; index < text.length; index += step, step = 1) {
    const char = text[index]
    if (char === '\'' || char === '"' || char === '`') {
      const end = char === '`' ? templateEnd(text, index) : text.indexOf(char, index + 1)
      step += end - index
      continue
    }
    if ('([{'.includes(char)) depth++
    if (')]}'.includes(char)) depth--
    if (char === ',' && depth === 0) {
      args.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  if (text.slice(start).trim()) args.push(text.slice(start).trim())
  return args
}

function templateEnd(text, open) {
  for (let index = open + 1, step = 1; index < text.length; index += step, step = 1) {
    if (text[index] === '\\') step += 1
    else if (text[index] === '$' && text[index + 1] === '{') step += closingBrace(text, index + 1) - index
    else if (text[index] === '`') return index
  }
  return text.length
}

/** Removes the class (and its doc comment) and returns the constructor's params and super argument. */
function removeClass(text, name) {
  const head = new RegExp(`^export class ${name} extends \\w+ \\{$`, 'mu').exec(text)
  if (!head) throw new Error(`${name}: declaration not found`)
  const end = text.indexOf('\n}\n', head.index) + 3
  const block = text.slice(head.index, end)
  const ctor = /constructor\(([^)]*)\)/u.exec(block)
  const params = ctor ? ctor[1].split(',').map((param) => replaceTail(param.trim(), /\??:/u)).filter(Boolean) : []
  const superOpen = block.indexOf('super(')
  const superArg = block.slice(superOpen + 6, closingParen(block, superOpen + 5))
  let start = head.index
  const before = text.slice(0, start)
  const docStart = trailingDocCommentStart(before)
  if (docStart >= 0) start = docStart
  const trailing = text.slice(end).startsWith('\n') ? 1 : 0
  return { text: text.slice(0, start) + text.slice(end + trailing), params, superArg }
}

function inlineCalls(text, name, params, superArg) {
  const call = new RegExp(`\\bnew ${name}\\(`, 'gu')
  let out = ''
  let last = 0
  let count = 0
  for (let match = call.exec(text); match; match = call.exec(text)) {
    const open = match.index + match[0].length - 1
    const close = closingParen(text, open)
    const args = splitArgs(text.slice(open + 1, close))
    let message = superArg
    params.forEach((param, index) => {
      if (args[index] !== undefined && args[index] !== param) message = message.replace(new RegExp(`\\b${param}\\b`, 'gu'), () => args[index])
    })
    out += `${text.slice(last, match.index)}new Error(${message})`
    last = close + 1
    call.lastIndex = close + 1
    count++
  }
  return { text: out + text.slice(last), count }
}

const write = process.argv.includes('--write')
for (const [name, [file]] of Object.entries(targets)) {
  const full = path.join(repoRoot, file)
  const original = readFileSync(full, 'utf8')
  const removed = removeClass(original, name)
  const inlined = inlineCalls(removed.text, name, removed.params, removed.superArg)
  console.log(`${file}: ${name} removed, ${inlined.count} call(s) inlined as new Error(${removed.superArg.slice(0, 60)}${removed.superArg.length > 60 ? '…' : ''})`)
  if (write) writeFileSync(full, inlined.text)
}
if (!write) console.log('dry run: pass --write to apply')
