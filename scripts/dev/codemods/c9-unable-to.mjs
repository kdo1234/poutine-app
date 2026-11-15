#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// C9-2: error text starts with "Unable to". Over src/ and electron/ TypeScript (tests included, generated files
// and .d.ts skipped), each StringLiteral, NoSubstitutionTemplateLiteral, TemplateHead or JsxText whose text starts
// with `Could not ` or `Failed to ` has those words replaced by `Unable to `. Comments are not nodes, so they stay.
// Swift (second pass): a string literal that starts with `Could not ` or `Failed to `. `--dry-run` prints each
// file:line text and writes nothing. `--swift-only` and `--ts-only` limit the pass.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import ts from 'typescript'

const wording = /^(Could not|Failed to) /u
const skip = (file) => /(?:\.generated\.|\.d\.ts$)/u.test(file)

/** The edits `source` needs: `{ start, end, from, to }` over node text, as character offsets. */
export function unableToEdits(fileName, source) {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const edits = []
  const visit = (node) => {
    const literal = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
    if (literal || ts.isJsxText(node)) {
      const start = node.getStart(sf) + (literal ? 1 : 0)
      const text = source.slice(start)
      const trimmedLead = ts.isJsxText(node) ? text.length - text.trimStart().length : 0
      const at = start + trimmedLead
      const m = wording.exec(source.slice(at))
      // fetch's own message is not ours to reword.
      if (m && at < node.end && !/^Failed to fetch/u.test(source.slice(at))) edits.push({ start: at, end: at + m[1].length, line: sf.getLineAndCharacterOfPosition(at).line + 1, from: m[1] })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return edits
}

export function applyEdits(source, edits) {
  let out = source
  for (const e of [...edits].sort((a, b) => b.start - a.start)) {
    const wordsLength = e.from.length
    // `Could not` -> `Unable to`; `Failed to` -> `Unable to`
    out = out.slice(0, e.start) + 'Unable to' + out.slice(e.start + wordsLength)
  }
  return out
}

export function swiftLineEdit(line) {
  return line.replace(/(")(Could not|Failed to) /gu, (_m, quote) => `${quote}Unable to `)
}

function main() {
  const dry = process.argv.includes('--dry-run')
  const files = (pattern) => splitLines(execFileSync(gitBin, ['ls-files', ...pattern], { encoding: 'utf8' })).filter((f) => f && !skip(f))
  let count = 0
  const filesTouched = []
  if (!process.argv.includes('--swift-only')) {
    for (const file of files(['src/*.ts', 'src/*.tsx', 'electron/*.ts'])) {
      const source = fs.readFileSync(file, 'utf8')
      const edits = unableToEdits(file, source)
      if (!edits.length) continue
      for (const e of edits) console.log(`${file}:${e.line} ${splitLines(source)[e.line - 1].trim().slice(0, 100)}`)
      count += edits.length
      filesTouched.push(file)
      if (!dry) fs.writeFileSync(file, applyEdits(source, edits))
    }
  }
  if (!process.argv.includes('--ts-only')) {
    for (const file of files(['*.swift'])) {
      const lines = splitLines(fs.readFileSync(file, 'utf8'))
      let n = 0
      const next = lines.map((line, i) => {
        const changed = swiftLineEdit(line)
        if (changed !== line) { n += 1; console.log(`${file}:${i + 1} ${line.trim().slice(0, 100)}`) }
        return changed
      })
      if (!n) continue
      count += n
      filesTouched.push(file)
      if (!dry) fs.writeFileSync(file, next.join('\n'))
    }
  }
  console.log(`${count} string(s) in ${filesTouched.length} file(s)${dry ? ' (dry run)' : ''}`)
}

if (import.meta.main) main()
