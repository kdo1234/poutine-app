import { splitLines } from '../../lib/splitLines.mjs'
/**
 * Item 58 (R14): an IPC handler whose whole failure path is
 *   try { BODY } catch (error) { return { ok: false, reason: <expr> } }
 * stops answering the failure and lets it reject, so it crosses the registration chokepoint
 * (createTrustedIpcMain, encodeIpcError) and the renderer reads the rejection. The try is
 * unwrapped: BODY stays, re-indented. A catch with any other statement (a cancel branch, a
 * log) is left for a hand edit and listed as skipped. Only the channels named are touched, so
 * the change lands area by area with its renderer consumers. Run from the repo root:
 *   node scripts/dev/codemods/58-ipc-throw.mjs --file electron/main.ts --channels a,b [--dry]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { stripFinalLineBreak } from '../../lib/textTails.mjs'
import { Project, SyntaxKind } from 'ts-morph'

function arg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const file = arg('--file')
const channels = new Set((arg('--channels') ?? '').split(',').map((c) => c.trim()).filter(Boolean))
const dry = process.argv.includes('--dry')
if (!file || channels.size === 0) {
  console.error('usage: 58-ipc-throw.mjs --file <file> --channels a,b [--dry]')
  process.exit(2)
}

/** The catch is exactly `return { ok: false, ... }`. */
function catchOnlyAnswersFailure(tryStatement) {
  const catchClause = tryStatement.getCatchClause()
  if (!catchClause || tryStatement.getFinallyBlock()) return false
  const statements = catchClause.getBlock().getStatements()
  if (statements.length !== 1 || !statements[0].isKind(SyntaxKind.ReturnStatement)) return false
  const value = statements[0].getExpression()
  if (!value?.isKind(SyntaxKind.ObjectLiteralExpression)) return false
  const ok = value.getProperty('ok')
  return ok?.isKind(SyntaxKind.PropertyAssignment) === true && ok.getInitializer()?.getText() === 'false'
}

function unwrappedText(tryStatement) {
  const block = tryStatement.getTryBlock().getText()
  const lines = splitLines(stripFinalLineBreak(block.slice(1, -1).replace(/^\n/u, '')))
  const indent = tryStatement.getIndentationText()
  return lines.map((line, index) => {
    const dedented = line.startsWith(`${indent}  `) ? line.slice(indent.length + 2) : line.trimStart()
    return index === 0 ? dedented : (dedented ? `${indent}${dedented}` : '')
  }).join('\n')
}

const project = new Project({ skipAddingFilesFromTsConfig: true })
const source = project.addSourceFileAtPath(file)
const seen = new Set()
const edits = []
for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
  const callee = call.getExpression().getText()
  if (!/(?:^|\.)handle$/u.test(callee)) continue
  const [channelArg, handler] = call.getArguments()
  const channel = channelArg?.isKind(SyntaxKind.StringLiteral) ? channelArg.getLiteralValue() : undefined
  if (!channel || !channels.has(channel)) continue
  seen.add(channel)
  const body = handler?.getBody?.()
  const tries = body?.isKind(SyntaxKind.Block) ? body.getStatements().filter((s) => s.isKind(SyntaxKind.TryStatement)) : []
  const target = tries.find(catchOnlyAnswersFailure)
  if (!target) {
    console.log(`skip ${channel}: no try whose catch only returns ok: false`)
    continue
  }
  edits.push({ channel, target })
}
// Spliced into the file text bottom-up (ts-morph's replaceWithText re-indents a multi-line text).
let text = readFileSync(file, 'utf8')
for (const { channel, target } of edits.reverse()) {
  console.log(`${dry ? 'would unwrap' : 'unwrap'} ${channel} (line ${target.getStartLineNumber()})`)
  text = text.slice(0, target.getStart()) + unwrappedText(target) + text.slice(target.getEnd())
}
for (const channel of channels) if (!seen.has(channel)) console.log(`missing ${channel}: no handle() call in ${file}`)
if (!dry) writeFileSync(file, text)
