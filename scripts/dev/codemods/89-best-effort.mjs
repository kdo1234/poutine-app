#!/usr/bin/env node
/**
 * Item 89 / CH11: states why a swallowed error is fine, one reason per site, from a table a person wrote after
 * reading each site. It never decides that a site is best-effort; a data-path read that must surface its error is
 * edited by hand and stays out of the table.
 *
 *   node scripts/dev/codemods/89-best-effort.mjs --list <path regex>      print each TypeScript site with its context
 *   node scripts/dev/codemods/89-best-effort.mjs <table.tsv>              dry run: the sites it would change
 *   node scripts/dev/codemods/89-best-effort.mjs <table.tsv> --apply      write them
 *
 * A table line is `<file>:<line><tab><reason>`; `<reason>` of `=` keeps the catch block's own comment as the reason.
 * The line must be a site scripts/lib/swallowedErrors.mjs counts, or the run stops and writes nothing. A catch's
 * comment goes inside its block, in place of a sole comment there. A promise catch's comment goes on the line above,
 * and takes over from a comment that was the handler's whole body.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import ts from 'typescript'
import { walkRepoFiles } from '../../lib/scanExcludes.mjs'
import { swallowedErrorLines } from '../../lib/swallowedErrors.mjs'
import { scriptKindFor } from '../../lib/voidCalls.mjs'

const indentOf = (text, position) => /^[ \t]*/u.exec(text.slice(text.lastIndexOf('\n', position - 1) + 1))[0]

const withLowerStart = (text) => (/^[A-Z][a-z]/u.test(text) ? `${text[0].toLowerCase()}${text.slice(1)}` : text)

/** The edit that states `reason` on the catch clause at `clause`. */
function catchEdit(source, clause, tree, reason) {
  const block = clause.block
  const open = block.getStart(tree)
  const close = block.getEnd() - 1
  const inside = source.slice(open + 1, close)
  const first = block.statements[0]
  const comments = ts.getLeadingCommentRanges(source, open + 1) ?? []
  const [comment] = comments
  const soleLineComment = comments.length === 1 && source.slice(comment.pos, comment.end).startsWith('//') ? comment : undefined
  const given = reason === '=' ? soleLineComment && withLowerStart(source.slice(soleLineComment.pos + 2, soleLineComment.end).trim()) : reason
  if (!given) throw new Error(`no comment to keep as the reason at line ${tree.getLineAndCharacterOfPosition(open).line + 1}`)
  const text = `// best-effort: ${given}`
  if (soleLineComment) return { start: soleLineComment.pos, end: soleLineComment.end, text }
  const indent = indentOf(source, clause.getStart(tree))
  if (first || inside.includes('\n')) return { start: open + 1, end: open + 1, text: `\n${indent}  ${text}` }
  return { start: open + 1, end: close, text: `\n${indent}  ${text}\n${indent}` }
}

/**
 * @param {string} source
 * @param {string} rel
 * @param {Map<number, string>} reasons the reason per 1-based line
 * @returns {string} the source with every reason stated
 */
export function stateReasons(source, rel, reasons) {
  const tree = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, scriptKindFor(rel))
  const counted = swallowedErrorLines(source, rel)
  const catches = new Set([...counted.emptyCatch, ...counted.catchDefaultReturn])
  const promises = new Set(counted.noopPromiseCatch)
  const edits = []
  const seen = new Set()
  const lineOf = (position) => tree.getLineAndCharacterOfPosition(position).line + 1
  const visit = (node) => {
    if (ts.isCatchClause(node)) {
      const line = lineOf(node.getStart(tree))
      if (reasons.has(line) && catches.has(line) && !seen.has(line)) {
        seen.add(line)
        edits.push(catchEdit(source, node, tree, reasons.get(line)))
      }
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'catch') {
      const line = lineOf(node.expression.name.getStart(tree))
      if (reasons.has(line) && promises.has(line) && !seen.has(line)) {
        seen.add(line)
        const start = source.lastIndexOf('\n', node.expression.name.getStart(tree) - 1) + 1
        const handler = node.arguments[0]
        const body = handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && ts.isBlock(handler.body) && handler.body.statements.length === 0 ? handler.body : null
        // The stated reason takes over from a comment that was the handler's whole body.
        const bodyComment = body && source.slice(body.getStart(tree) + 1, body.getEnd() - 1).trim().startsWith('//') ? source.slice(body.getStart(tree) + 1, body.getEnd() - 1).trim() : null
        if (body && bodyComment) edits.push({ start: body.getStart(tree), end: body.getEnd(), text: '{}' })
        const reason = reasons.get(line) === '=' && bodyComment ? withLowerStart(bodyComment.slice(2).trim()) : reasons.get(line)
        edits.push({ start, end: start, text: `${indentOf(source, start + 1)}// best-effort: ${reason}\n` })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const missing = [...reasons.keys()].filter((line) => !seen.has(line))
  if (missing.length > 0) throw new Error(`${rel}: no swallowed error at line ${missing.join(', ')}`)
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((text, edit) => `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`, source)
}

/** @param {string} tableText @returns {Map<string, Map<number, string>>} */
export function parseTable(tableText) {
  const byFile = new Map()
  for (const row of tableText.split(/\r?\n/u)) {
    if (!row.trim() || row.startsWith('#')) continue
    const match = /^(.+):(\d+)\t(.+)$/u.exec(row)
    if (!match) throw new Error(`bad table line: ${row}`)
    const [, file, line, reason] = match
    if (!byFile.has(file)) byFile.set(file, new Map())
    byFile.get(file).set(Number(line), reason.trim())
  }
  return byFile
}

function list(pattern) {
  const isTest = (rel) => /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel) || /(?:^|\/)(?:tests?|Tests?)\//u.test(rel)
  for (const { path, rel } of walkRepoFiles(process.cwd(), ['src', 'electron', 'scripts', 'shared', 'sandbox', 'ios'], { skipDirNames: ['public', 'fixtures', '__fixtures__'] })) {
    if (!pattern.test(rel) || scriptKindFor(rel) === null || isTest(rel) || rel.includes('.generated.')) continue
    const source = readFileSync(path, 'utf8')
    const rows = source.split(/\r?\n/u)
    for (const [kind, lines] of Object.entries(swallowedErrorLines(source, rel))) {
      for (const line of lines) console.log(`${rel}:${line} ${kind[0]} | ${rows.slice(Math.max(0, line - 3), line + 1).map((row) => row.trim()).join(' / ')}`)
    }
  }
}

if (import.meta.main) {
  const [first, second] = process.argv.slice(2)
  if (first === '--list') list(new RegExp(second, 'u'))
  else {
    let changed = 0
    const out = []
    for (const [rel, reasons] of parseTable(readFileSync(first, 'utf8'))) {
      const source = readFileSync(rel, 'utf8')
      const next = stateReasons(source, rel, reasons)
      if (next !== source) changed += 1
      out.push([rel, next])
      console.log(`${rel}: ${reasons.size} site(s)`)
    }
    if (second === '--apply') for (const [rel, next] of out) writeFileSync(rel, next)
    console.log(`${second === '--apply' ? 'wrote' : 'would change'} ${changed} file(s)`)
  }
}
