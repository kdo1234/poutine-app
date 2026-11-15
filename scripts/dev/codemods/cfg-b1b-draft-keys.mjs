#!/usr/bin/env node
// CFG-B1b-1: a draft is named after its field. Rewrites the string-literal field-name argument of
// draftField / patchDraft / patchFieldDraft calls under src/ by the kind the file belongs to.
// Usage: node scripts/dev/codemods/cfg-b1b-draft-keys.mjs [--dry] [--tests]
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'
import ts from 'typescript'

const dry = process.argv.includes('--dry')
const withTests = process.argv.includes('--tests')

const KIND_MAPS = {
  task: { project: 'projectId' },
  note: { project: 'projectId', task: 'taskId', transcript: 'transcriptId' },
  transcript: { project: 'projectId', task: 'taskId', participant: 'participants', suggestion: 'taskSuggestions' },
  paper: { project: 'projectId' },
  source: { project: 'projectId' },
  project: { owner: 'ownerId', participant: 'members' },
}
const OLD_NAMES = new Set(['project', 'task', 'transcript', 'participant', 'owner', 'suggestion'])
const CALLEES = new Set(['draftField', 'patchDraft', 'patchFieldDraft', 'drafts', 'frozen'])
const FUNCTION_KIND = {
  taskEditorState: 'task', noteDraftReferences: 'note', transcriptEditorState: 'transcript',
  paperEditorState: 'paper', sourceEditorState: 'source', projectEditorState: 'project',
}

function kindForFile(file) {
  const name = basename(file).replace(/\.(test\.)?tsx?$/, '')
  if (/transcript/i.test(name)) return 'transcript'
  if (/note/i.test(name)) return 'note'
  if (/paper/i.test(name)) return 'paper'
  if (/source/i.test(name)) return 'source'
  if (/project|personPanelModel/i.test(name)) return 'project'
  if (/task|appHelpers/i.test(name)) return 'task'
  return null
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(entry)) out.push(p)
  }
  return out
}

let changed = 0
let undecided = 0
for (const file of walk('src')) {
  const isTest = /\.test\.tsx?$/.test(file)
  if (isTest !== withTests) continue
  const text = readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const edits = []
  const visit = (node, fn) => {
    let current = fn
    if (ts.isFunctionDeclaration(node) && node.name) current = node.name.text
    if (ts.isCallExpression(node)) {
      const callee = ts.isIdentifier(node.expression) ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
      if (CALLEES.has(callee)) {
        const index = callee === 'patchFieldDraft' ? 0 : 1
        const arg = node.arguments[index]
        if (arg && ts.isStringLiteral(arg) && OLD_NAMES.has(arg.text)) {
          const kind = FUNCTION_KIND[current] ?? kindForFile(file)
          const next = kind ? KIND_MAPS[kind][arg.text] : undefined
          const line = sf.getLineAndCharacterOfPosition(arg.getStart()).line + 1
          if (next) edits.push({ start: arg.getStart() + 1, end: arg.getEnd() - 1, next, line, old: arg.text })
          else if (!(kind === 'transcript' && arg.text === 'transcript')) {
            undecided += 1
            console.log(`UNDECIDED ${file}:${line}`)
          }
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, current))
  }
  visit(sf, '')
  if (!edits.length) continue
  let out = text
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.next + out.slice(e.end)
  for (const e of edits) if (dry) console.log(`${file}:${e.line} ${e.old} -> ${e.next}`)
  changed += edits.length
  if (!dry) writeFileSync(file, out)
}
console.log(`${dry ? 'would change' : 'changed'} ${changed} call sites; UNDECIDED ${undecided}`)
