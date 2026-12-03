// p7 merge proof: what a change to the merge engine, its policy or its vectors must show.
//  1. engineHashes: a hash per module of the merge entry's import closure, over the module's
//     statements as its tokens, without comments or layout, minus the "kind data" statements below
//     (the objectSchemas literal and its builders) and minus mergePolicy.generated.ts (snapshotted
//     as JSON instead). Moving kind facts, comments and formatting leave every hash alone.
//  2. snapshotTrailerProblem: a change to a snapshot file needs a `Snapshot-Change:` trailer.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { isSnapshotPath } from './snapshotPaths.mjs'
import { replaceTail } from './textTails.mjs'

export const mergeEntry = 'src/domain/mergeEngineBundleEntry.ts'
export const engineHashesPath = 'shared/contracts/merge/engine-hashes.json'
export const policySnapshotPath = 'shared/contracts/merge/policy-snapshot.json'
export const ruleChoicePath = 'shared/contracts/merge/rule-choice.json'
export const snapshotFiles = [engineHashesPath, policySnapshotPath, ruleChoicePath]
/** modules whose whole content is snapshotted elsewhere */
export const skippedModules = new Set(['src/domain/mergePolicy.generated.ts', 'src/domain/kindData.ts', 'src/domain/kindTypes.generated.ts', 'src/domain/recordHooks.generated.ts'])
/** top-level declarations that are kind facts or only build them: not engine */
export const kindDataStatements = {
  'src/domain/objectSchemas.ts': new Set(['objectSchemas', 'baseFields', 'field', 'panelHiddenField', 'withStatusOptions', 'ObjectFieldType', 'viewField', 'kindSchemasView']),
  'src/domain/objectStorage.ts': new Set(['normalObjectStorageConfigs', 'normalObjectStorageConfig', 'kindStorageView']),
}

function statementName(statement) {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.map((d) => d.name.getText()).join(',')
  return statement.name?.getText() ?? null
}

function resolveImport(from, specifier, root) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(join(root, from)), replaceTail(specifier, /\?/u))
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`]) {
    if (existsSync(candidate) && candidate.match(/\.(ts|tsx|mjs)$/u)) return relative(root, candidate).replace(/\\/g, '/')
  }
  return null
}

export function importClosure(root, entry = mergeEntry) {
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    // a skipped module is not hashed, but what it imports still is (recordHooks.generated.ts reaches personRecord and taskRecord)
    const info = ts.preProcessFile(readFileSync(join(root, file), 'utf8'), true, false)
    for (const imported of info.importedFiles) {
      const target = resolveImport(file, imported.fileName, root)
      if (target) queue.push(target)
    }
  }
  return [...seen].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))
}

export function moduleEngineText(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const leaves = (node) => {
    if (ts.isJSDoc(node)) return []
    const children = node.getChildren(source)
    return children.length === 0 ? [node.getText(source)] : children.flatMap(leaves)
  }
  const skip = kindDataStatements[file] ?? new Set()
  return source.statements
    .filter((statement) => !skip.has(statementName(statement) ?? '\0'))
    .map((statement) => leaves(statement).join(' '))
    .join('\n')
}

export function engineHashes(root) {
  const hashes = {}
  for (const file of importClosure(root)) {
    if (skippedModules.has(file)) continue
    hashes[file] = createHash('sha256').update(moduleEngineText(file, readFileSync(join(root, file), 'utf8'))).digest('hex').slice(0, 16)
  }
  return hashes
}

/** one problem line when `changedFiles` touch a snapshot and `message` has no Snapshot-Change trailer */
export function snapshotTrailerProblem(changedFiles, message, trailers) {
  const touched = changedFiles.filter((file) => snapshotFiles.includes(file) || isSnapshotPath(file))
  if (!touched.length) return null
  if (/^Snapshot-Change: \S/mu.test(trailers)) return null
  return `${touched.join(', ')} changed without a "Snapshot-Change: <why merge results change>" trailer`
}
