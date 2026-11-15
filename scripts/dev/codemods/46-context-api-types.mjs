#!/usr/bin/env node
/**
 * Item 46 (CH15): move each AppShell context's Api type family into a sibling
 * *ContextTypes.ts module so the context's hooks module no longer type-imports
 * the provider module. That type-only back edge was half of each of the 13
 * Context <-> Hooks import cycles dependency-cruiser reports.
 *
 * For every pair below the codemod:
 *   1. cuts the named exported type/interface declarations (with their doc
 *      comments) out of XContext.tsx into a new XContextTypes.ts,
 *   2. copies the type-only imports those declarations reference,
 *   3. repoints the hooks module's import at XContextTypes.ts, and
 *   4. repoints every other importer of a moved name at XContextTypes.ts.
 *
 * ProviderProps stay in the context module (the provider's callers import
 * them); they import the Api type from the types module.
 *
 * Dry run by default; pass --write to apply.
 *
 *   node scripts/dev/codemods/46-context-api-types.mjs
 *   node scripts/dev/codemods/46-context-api-types.mjs --write
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Project } from 'ts-morph'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const contextsDir = 'src/app/contexts'
const write = process.argv.includes('--write')

/** Context module -> hooks module -> exported type names that move. */
const specs = [
  { context: 'ChatRuntimeContext.tsx', hooks: 'ChatRuntimeContextHooks.ts', names: ['AssistantChatRuntime', 'AssistantAdapter', 'ChatRuntimeApi'] },
  { context: 'EvalRuntimeContext.tsx', hooks: 'EvalRuntimeContextHooks.ts', names: ['TaskEvalRuntime', 'EvalRuntimeApi'] },
  { context: 'KeyboardShortcutsContext.tsx', hooks: 'KeyboardShortcutsContextHooks.ts', names: ['KeyboardShortcutsApi'] },
  { context: 'ModelConfigContext.tsx', hooks: 'ModelConfigContextHooks.ts', names: ['ModelConfigApi'] },
  { context: 'NavigationContext.tsx', hooks: 'NavigationContextHooks.ts', names: ['NavigationApi'] },
  { context: 'PanelHelpersContext.tsx', hooks: 'PanelHelpersContextHooks.ts', names: ['RelatedSectionRenderOptions', 'PanelKitApi'] },
  { context: 'RecordActionsContext.tsx', hooks: 'RecordActionsContextHooks.ts', names: ['RecordActionsApi'] },
  { context: 'ReferencesContext.tsx', hooks: 'ReferencesContextHooks.ts', names: ['ReferencesCoreApi', 'ReferencesApi', 'ReferencesBridgeSlice'] },
  { context: 'SessionContext.tsx', hooks: 'SessionContextHooks.ts', names: ['SessionApi'] },
  { context: 'VaultDraftsContext.tsx', hooks: 'VaultDraftsContextHooks.ts', names: ['VaultDraftsCoreApi', 'VaultDraftsApi', 'VaultDraftsBridgeSlice'] },
  { context: 'VaultRecordsContext.tsx', hooks: 'vaultRecordsContextObjects.ts', names: ['VaultRecordsCoreApi', 'VaultRecordsApi', 'VaultRecordsBridgeSlice', 'VaultRecordPanelHelpers'] },
  { context: 'VaultSettingsContext.tsx', hooks: 'VaultSettingsContextHooks.ts', names: ['VaultSettingsApi'] },
  { context: 'WorkspaceContext.tsx', hooks: 'WorkspaceContextHooks.ts', names: ['WorkspaceApi'] },
]

const project = new Project({ skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true })

/** Planned writes, rel path -> text, printed or applied at the end. */
const outputs = new Map()
const notes = []

function readRel(rel) {
  if (outputs.has(rel)) return outputs.get(rel)
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8')
}

function stage(rel, text) {
  outputs.set(rel, text)
}

/** Comments are not references: a {@link} or prose mention must not hold an import. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/\/\/[^\n]*/gu, ' ')
}

/** Word-boundary reference check. */
function references(text, name) {
  return new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`, 'u').test(stripComments(text))
}

/**
 * Drop import specifiers the remaining text no longer references (context files
 * only). Multi-line imports keep one specifier per line; empty imports go.
 */
function pruneUnusedImports(rel, text) {
  const sf = project.createSourceFile(rel, text, { overwrite: true })
  const edits = []
  // Reference checks run on the body with every import statement and every
  // `export ... from` re-export blanked out, so their own text never counts as a use.
  let body = text
  const blanked = [
    ...sf.getImportDeclarations().map((n) => n),
    ...sf.getExportDeclarations().map((n) => n),
  ]
  for (const node of blanked.sort((a, b) => b.getPos() - a.getPos())) {
    body = `${body.slice(0, node.getPos())}${' '.repeat(node.getEnd() - node.getPos())}${body.slice(node.getEnd())}`
  }
  for (const imp of sf.getImportDeclarations()) {
    const defaultImport = imp.getDefaultImport()?.getText()
    const namespaceImport = imp.getNamespaceImport()?.getText()
    const kept = []
    for (const named of imp.getNamedImports()) {
      if (references(body, named.getName())) kept.push(named.getText())
    }
    const keepDefault = defaultImport && references(body, defaultImport)
    const keepNamespace = namespaceImport && references(body, namespaceImport)
    if (kept.length === imp.getNamedImports().length && (keepDefault || !defaultImport) && (keepNamespace || !namespaceImport)) continue
    const parts = []
    if (keepDefault) parts.push(defaultImport)
    if (keepNamespace) parts.push(`* as ${namespaceImport}`)
    if (kept.length > 0) parts.push(`{ ${kept.join(', ')} }`)
    if (parts.length === 0) {
      edits.push({ start: imp.getPos(), end: imp.getEnd(), text: '' })
    } else {
      edits.push({ start: imp.getStart(), end: imp.getEnd(), text: `${imp.isTypeOnly() ? 'import type' : 'import'} ${parts.join(', ')} from '${imp.getModuleSpecifierValue()}'` })
    }
  }
  let next = text
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
  }
  return next.replace(/\n{3,}/gu, '\n\n').replace(/(?<![ \t])[ \t]+\n/gu, '\n')
}

for (const spec of specs) {
  const contextRel = `${contextsDir}/${spec.context}`
  const hooksRel = `${contextsDir}/${spec.hooks}`
  const base = spec.context.replace(/\.tsx$/u, '')
  const typesRel = `${contextsDir}/${base}Types.ts`
  if (fs.existsSync(path.join(repoRoot, typesRel))) throw new Error(`${typesRel} already exists`)

  const source = readRel(contextRel)
  const sf = project.createSourceFile(contextRel, source, { overwrite: true })

  // 1. Collect the declarations to move, with doc comments attached.
  const moved = []
  for (const name of spec.names) {
    const node = sf.getInterface(name) ?? sf.getTypeAlias(name)
    if (!node) throw new Error(`${contextRel}: no interface or type alias named ${name}`)
    const text = source.slice(node.getPos(), node.getEnd()).replace(/^\s+/u, '')
    moved.push({ name, text, pos: node.getPos(), end: node.getEnd() })
  }
  const movedText = moved.map((m) => m.text).join('\n')

  // 2. A moved block may not reference a same-file top-level declaration that stays.
  for (const decl of [...sf.getInterfaces(), ...sf.getTypeAliases()]) {
    const name = decl.getName()
    if (!spec.names.includes(name) && references(movedText, name)) {
      throw new Error(`${contextRel}: moved types reference ${name}, which is not moving`)
    }
  }

  // 3. The type-only imports the moved blocks need (same dir: specifiers unchanged).
  const neededByModule = new Map()
  for (const imp of sf.getImportDeclarations()) {
    const moduleSpecifier = imp.getModuleSpecifierValue()
    const used = []
    const def = imp.getDefaultImport()
    if (def && references(movedText, def.getText())) used.push(def.getText())
    const ns = imp.getNamespaceImport()
    if (ns && references(movedText, ns.getText())) used.push(`* as ${ns.getText()}`)
    for (const named of imp.getNamedImports()) {
      if (references(movedText, named.getName())) used.push(named.getText().replace(/^type /u, ''))
    }
    if (used.length > 0) neededByModule.set(moduleSpecifier, used)
  }
  const typesImports = [...neededByModule.entries()]
    .map(([mod, names]) => `import type { ${names.join(', ')} } from '${mod}'`)
    .join('\n')

  // 4. Remove the declarations (trivia start .. node end), last first.
  let nextContext = source
  for (const m of [...moved].sort((a, b) => b.pos - a.pos)) {
    nextContext = nextContext.slice(0, m.pos) + nextContext.slice(m.end)
  }
  nextContext = nextContext.replace(/\n{3,}/gu, '\n\n')

  // 5. The context still referencing a moved name imports it from the types module.
  const stillUsed = spec.names.filter((name) => references(nextContext, name))
  if (stillUsed.length > 0) {
    const importLines = [...nextContext.matchAll(/^import .*$/gmu)]
    if (importLines.length === 0) throw new Error(`${contextRel}: no import block to extend`)
    const last = importLines[importLines.length - 1]
    const at = last.index + last[0].length
    nextContext = `${nextContext.slice(0, at)}\nimport type { ${stillUsed.join(', ')} } from './${base}Types'${nextContext.slice(at)}`
  }
  nextContext = pruneUnusedImports(contextRel, nextContext)
  stage(contextRel, nextContext)

  // 6. The types module.
  const header = `/**\n * The ${base} value contract (CH15): the Api types live here so the hooks\n * module and consumers import them without importing the provider module.\n */\n`
  stage(typesRel, `${header}${typesImports ? `${typesImports}\n\n` : ''}${moved.map((m) => m.text).join('\n\n')}\n`)

  // 7. The hooks module imports the moved names from the types module.
  let hooks = readRel(hooksRel)
  const hooksImport = new RegExp(`(import type \\{[^}]*\\} from ')\\./${base}(')`, 'u')
  if (!hooksImport.test(hooks)) throw new Error(`${hooksRel}: expected a type import from ./${base}`)
  hooks = hooks.replace(hooksImport, `$1./${base}Types$2`)
  stage(hooksRel, hooks)

  // 8. Every other importer of a moved name from the context module.
  const contextModule = `${contextsDir}/${base}`
  const candidates = []
  collectCandidates('src', candidates)
  collectCandidates('electron', candidates)
  collectCandidates('tests', candidates)
  for (const rel of candidates) {
    if (rel === contextRel || rel === hooksRel || rel === typesRel) continue
    const text = readRel(rel)
    if (!text.includes(base)) continue
    const dir = path.posix.dirname(rel)
    const fileSfs = project.createSourceFile(rel, text, { overwrite: true })
    let next = text
    let touched = false
    for (const imp of [...fileSfs.getImportDeclarations()].reverse()) {
      const specifier = imp.getModuleSpecifierValue()
      if (!specifier.startsWith('.')) continue
      const resolved = path.posix.normalize(path.posix.join(dir, specifier))
      if (resolved !== contextModule) continue
      const movedHere = imp.getNamedImports().filter((n) => spec.names.includes(n.getName()))
      if (movedHere.length === 0) continue
      const kept = imp.getNamedImports().filter((n) => !spec.names.includes(n.getName()))
      const typesSpecifier = specifier.replace(new RegExp(`${base}$`, 'u'), `${base}Types`)
      const pieces = []
      if (kept.length > 0 || imp.getDefaultImport() || imp.getNamespaceImport()) {
        // An import type statement must not keep inline `type` modifiers on its specifiers.
        const keptText = (k) => (imp.isTypeOnly() ? k.getText().replace(/^type /u, '') : k.getText())
        const rebuilt = [
          imp.getDefaultImport()?.getText(),
          imp.getNamespaceImport() ? `* as ${imp.getNamespaceImport().getText()}` : undefined,
          kept.length > 0 ? `{ ${kept.map(keptText).join(', ')} }` : undefined,
        ].filter(Boolean).join(', ')
        pieces.push(`${imp.isTypeOnly() ? 'import type' : 'import'} ${rebuilt} from '${specifier}'`)
      }
      pieces.push(`import type { ${movedHere.map((n) => n.getText().replace(/^type /u, '')).join(', ')} } from '${typesSpecifier}'`)
      next = `${next.slice(0, imp.getStart())}${pieces.join('\n')}${next.slice(imp.getEnd())}`
      touched = true
    }
    if (touched) {
      stage(rel, next)
      notes.push(`${rel}: repointed ${spec.names.filter((n) => references(text, n)).join(', ')}`)
    }
  }
  project.removeSourceFile(sf)
}

function collectCandidates(dirRel, out) {
  const abs = path.join(repoRoot, dirRel)
  if (!fs.existsSync(abs)) return
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dirRel}/${entry.name}`
    if (entry.isDirectory()) {
      collectCandidates(rel, out)
    } else if (/\.[jt]sx?$/u.test(entry.name)) {
      out.push(rel)
    }
  }
}

const countLines = (text) => (text.match(/\n/gu) ?? []).length + 1

const dumpIndex = process.argv.indexOf('--dump')
if (dumpIndex !== -1) {
  const dumpDir = path.resolve(process.argv[dumpIndex + 1])
  for (const [rel, text] of outputs) {
    const target = path.join(dumpDir, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  console.log(`dumped ${outputs.size} files to ${dumpDir}`)
  process.exit(0)
}

console.log(`${write ? 'APPLYING' : 'DRY RUN'}: ${outputs.size} files`)
for (const [rel, text] of [...outputs.entries()].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))) {
  const beforePath = path.join(repoRoot, rel)
  const before = fs.existsSync(beforePath) ? fs.readFileSync(beforePath, 'utf8') : ''
  console.log(`  ${rel}: ${countLines(before)} -> ${countLines(text)} lines`)
  if (write) fs.writeFileSync(beforePath, text)
}
for (const note of notes.sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))) console.log(`  repoint ${note}`)
if (!write) console.log('dry run only; pass --write to apply')
