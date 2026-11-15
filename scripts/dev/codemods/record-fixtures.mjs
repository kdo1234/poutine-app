#!/usr/bin/env node
/**
 * R15d: point fixture imports at src/test/recordFixtures.ts and delete the copied local
 * `function <kind>Record`, `deferred`, `okReport` and `failedReport` helpers. Dry run by
 * default; pass --write to apply. makeDeps and installPlatform stay (each builds a different
 * object); the local-record-fixtures ratchet counts them.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..')
const kindRecord = /^(?:person|project|task|note|transcript|paper|source|schedule|report|attachment|card|study|team|learnday|learnpack)Record$/u
const skip = new Set([
  'src/test/recordFixtures.ts',
  'src/test/recordFixtures.test.ts',
  'src/test/objectMutationReportFixtures.ts',
  'src/test/readModelRecordFixtures.ts',
  'src/test/fixtureFactories.ts',
])
const deleteFiles = ['src/test/readModelRecordFixtures.ts', 'src/test/fixtureFactories.ts']

const orchestratorFailed = {
  'src/app/orchestrators/noteOrchestrators.test.ts': "{ kind: 'note', objectId: 'note_linked' }",
  'src/app/orchestrators/paperOrchestrators.test.ts': "{ kind: 'paper', objectId: 'paper_failed' }",
  'src/app/orchestrators/personOrchestrators.test.ts': "{ kind: 'person', objectId: 'person_one' }",
  'src/app/orchestrators/taskOrchestrators.test.ts': "{ kind: 'task', objectId: 'task_one' }",
  'src/app/orchestrators/transcriptOrchestrators.test.ts': "{ kind: 'transcript', objectId: 'transcript_failed', operation: 'delete' }",
  'src/app/orchestrators/sourceOrchestrators.test.ts': "{ kind: 'source', objectId: 'source_failed' }",
}

const renamedFailed = {
  'src/app/orchestrators/projectOrchestrators.test.ts': 'projectDeleteFailedReport',
  'src/app/orchestrators/renameOrchestrators.test.ts': 'renameSaveFailedReport',
  'src/app/quickEntryActions.test.ts': 'quickEntryFailedReport',
  'src/app/taskSnoozeActions.test.ts': 'taskSnoozeFailedReport',
  'src/app/trackerMirrorPersonCreate.test.ts': 'trackerPersonFailedReport',
  'src/app/transcriptPanelHelpers.test.ts': 'transcriptSaveFailedReport',
  'src/app/useObjectDragAndDrop.test.tsx': 'dragDropFailedReport',
}

function scriptKind(rel) {
  return rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
}

function parse(rel, source) {
  return ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, scriptKind(rel))
}

function moduleSpecifier(fromRel) {
  let rel = path.relative(path.dirname(fromRel), 'src/test/recordFixtures.ts').replaceAll('\\', '/')
  rel = rel.replace(/\.ts$/u, '')
  if (!rel.startsWith('.')) rel = `./${rel}`
  return rel
}

function applyEdits(source, edits) {
  const ordered = [...edits].sort((a, b) => b.start - a.start)
  let text = source
  for (const edit of ordered) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end)
  return text
}

function propertyText(sf, source, prop) {
  return source.slice(prop.getStart(sf), prop.end)
}

function propertyName(prop) {
  if ((ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && prop.name) {
    if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text
  }
  return null
}

/** A `return { ...defaults, ...param }` or `return fixture({ ...defaults, ...param })` body. */
function simpleReturn(sf, source, fn) {
  const statement = fn.body?.statements?.length === 1 ? fn.body.statements[0] : null
  if (!statement || !ts.isReturnStatement(statement) || !statement.expression) return null
  const param = fn.parameters[0]?.name && ts.isIdentifier(fn.parameters[0].name) ? fn.parameters[0].name.text : null
  const expression = statement.expression
  if (ts.isObjectLiteralExpression(expression)) return literalReturn(sf, source, expression, param)
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.arguments.length === 1 && ts.isObjectLiteralExpression(expression.arguments[0])) {
    const inner = literalReturn(sf, source, expression.arguments[0], param)
    if (!inner) return null
    return { ...inner, callee: expression.expression.text }
  }
  return null
}

function literalReturn(sf, source, expression, param) {
  const props = [...expression.properties]
  let spread = null
  if (props.length > 0 && ts.isSpreadAssignment(props[props.length - 1])) {
    const last = props[props.length - 1]
    if (!param || !ts.isIdentifier(last.expression) || last.expression.text !== param) return null
    spread = param
    props.pop()
  }
  if (props.some((prop) => ts.isSpreadAssignment(prop))) return null
  return { fields: props.map((prop) => ({ name: propertyName(prop), text: propertyText(sf, source, prop) })), spread, callee: null }
}

function mergedFields(sf, source, fields, arg) {
  if (!arg) return fields
  if (!ts.isObjectLiteralExpression(arg)) {
    return [...fields, { name: null, text: `...${source.slice(arg.getStart(sf), arg.end)}` }]
  }
  const overridden = new Set([...arg.properties].map(propertyName).filter(Boolean))
  const kept = fields.filter((field) => field.name == null || !overridden.has(field.name))
  return [...kept, ...[...arg.properties].map((prop) => ({ name: propertyName(prop), text: propertyText(sf, source, prop) }))]
}

function rewriteCall(sf, source, call, shape) {
  if (call.arguments.length > 1) return null
  const fields = mergedFields(sf, source, shape.fields, call.arguments[0])
  const callee = shape.callee ?? call.expression.getText(sf)
  return `${callee}({ ${fields.map((field) => field.text).join(', ')} })`
}

function callsOf(sf, name, outside) {
  const found = []
  function visit(node) {
    if (outside(node)) return
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

function ensureImport(sf, source, names, specifier) {
  if (names.size === 0) return []
  const wanted = [...names]
  const existing = sf.statements.find((statement) => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === specifier && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings))
  if (existing && ts.isNamedImports(existing.importClause.namedBindings)) {
    const have = new Set(existing.importClause.namedBindings.elements.map((element) => element.name.text))
    const add = wanted.filter((name) => !have.has(name))
    if (add.length === 0) return []
    const last = existing.importClause.namedBindings.elements.at(-1)
    return [{ start: last.end, end: last.end, text: `, ${add.join(', ')}` }]
  }
  const imports = sf.statements.filter((statement) => ts.isImportDeclaration(statement))
  const at = imports.length > 0 ? imports[imports.length - 1].end : 0
  const line = `\nimport { ${wanted.join(', ')} } from '${specifier}'`
  return [{ start: at, end: at, text: at === 0 ? `${line.trim()}\n` : line }]
}

function rewriteFixtureSource(rel, source) {
  const imported = new Set()
  let text = source.replace(/from (['"])([^'"]*)readModelRecordFixtures\1/gu, 'from $1$2recordFixtures$1')
  text = text.replace(/from (['"])([^'"]*)fixtureFactories\1/gu, 'from $1$2recordFixtures$1')
  const sf = parse(rel, text)
  const edits = []
  const functions = []
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) functions.push(node)
    ts.forEachChild(node, visit)
  }
  visit(sf)

  for (const fn of functions) {
    const name = fn.name.text
    const outside = (node) => node.pos >= fn.pos && node.end <= fn.end
    if (name === 'deferred' || name === 'okReport') {
      edits.push({ start: fn.getStart(sf), end: fn.end, text: '' })
      imported.add(name)
      continue
    }
    if (name === 'failedReport') {
      edits.push({ start: fn.getStart(sf), end: fn.end, text: '' })
      const rename = renamedFailed[rel]
      const defaults = orchestratorFailed[rel]
      if (rename) {
        imported.add(rename)
        for (const call of callsOf(sf, name, outside)) {
          edits.push({ start: call.expression.getStart(sf), end: call.expression.end, text: rename })
        }
      } else if (defaults) {
        imported.add('failedReport')
        for (const call of callsOf(sf, name, outside)) {
          const args = call.arguments
          const rendered = args.length === 0
            ? `failedReport('', {}, ${defaults})`
            : args.length === 1
              ? `failedReport(${text.slice(args[0].getStart(sf), args[0].end)}, {}, ${defaults})`
              : `failedReport(${text.slice(args[0].getStart(sf), args[0].end)}, ${text.slice(args[1].getStart(sf), args[1].end)}, ${defaults})`
          edits.push({ start: call.getStart(sf), end: call.end, text: rendered })
        }
      }
      continue
    }
    if (!kindRecord.test(name)) continue
    if (rel.endsWith('mountedVaultSession.prop.test.ts') && name === 'taskRecord') {
      edits.push({ start: fn.getStart(sf), end: fn.end, text: '' })
      imported.add('seededTaskRecord')
      for (const call of callsOf(sf, name, outside)) {
        edits.push({ start: call.expression.getStart(sf), end: call.expression.end, text: 'seededTaskRecord' })
      }
      continue
    }
    const shape = simpleReturn(sf, text, fn)
    if (!shape) continue
    const callEdits = []
    let failed = false
    for (const call of callsOf(sf, name, outside)) {
      if (!shape.spread && call.arguments.length > 0) { failed = true; break }
      const rendered = rewriteCall(sf, text, call, shape)
      if (rendered == null) { failed = true; break }
      callEdits.push({ start: call.getStart(sf), end: call.end, text: rendered })
    }
    if (failed) continue
    if (!shape.callee) imported.add(name)
    edits.push(...callEdits, { start: fn.getStart(sf), end: fn.end, text: '' })
  }
  text = applyEdits(text, edits)
  const again = parse(rel, text)
  text = applyEdits(text, ensureImport(again, text, imported, moduleSpecifier(rel)))
  return text
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(?:ts|tsx)$/u.test(entry.name)) out.push(full)
  }
}

function main() {
  const write = process.argv.includes('--write')
  const files = []
  walk(path.join(repoRoot, 'src'), files)
  walk(path.join(repoRoot, 'electron'), files)
  let changed = 0
  for (const full of files) {
    const rel = path.relative(repoRoot, full)
    if (skip.has(rel)) continue
    const before = fs.readFileSync(full, 'utf8')
    if (!/function\s+(?:deferred|okReport|failedReport|(?:person|project|task|note|transcript|paper|source|schedule|report|attachment|card|study|team|learnday|learnpack)Record)\b|readModelRecordFixtures|fixtureFactories/u.test(before)) continue
    const after = rewriteFixtureSource(rel, before)
    if (after === before) continue
    changed += 1
    console.log(rel)
    if (write) fs.writeFileSync(full, after)
  }
  for (const rel of deleteFiles) {
    console.log(`delete ${rel}`)
    if (write) fs.rmSync(path.join(repoRoot, rel), { force: true })
  }
  console.log(`${changed} file(s) ${write ? 'written' : 'would change'}`)
}

if (import.meta.main) main()

export { rewriteFixtureSource }
