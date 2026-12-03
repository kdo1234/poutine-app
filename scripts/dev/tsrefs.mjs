#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/tsrefs.mjs: exact TypeScript references in one call, for plan agents (instead of several rg/read rounds).
//
//   node scripts/dev/tsrefs.mjs <Symbol> [--in <file>] [--no-tests]   definition(s) of an exported symbol, every reference
//                                                (file:line: code), and the files that import it
//   node scripts/dev/tsrefs.mjs A B C            each name in turn under a `== <Name>` header, the cap split fairly
//   node scripts/dev/tsrefs.mjs --find <regex> [--no-tests]   the exported names matching the regex (case-insensitive),
//                                                each with its kind and definition file:line, sorted; combines with names
//   node scripts/dev/tsrefs.mjs --importers <file> [--no-tests]       every file that imports, re-exports or dynamically
//                                                imports that module
//
// Run it (node scripts/dev/tsrefs.mjs) from inside a worktree. The first call starts a daemon for that worktree, which keeps the
// TypeScript project (tsconfig.app.json + tsconfig.node.json) loaded; every later call re-reads only the files
// that changed, were added or were removed since the last call, so it answers in well under a second. The daemon
// exits after 30 idle minutes. `--no-daemon` runs one-shot. Output is capped at ~6 KB.
import { createRequire } from 'node:module'
import { statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { askOrStart, bootstrap, serve, socketPaths } from './daemon-lib.mjs'
import { findRegex, parseRefsArgs, renderSections } from './refs-sections.mjs'

const SELF = fileURLToPath(import.meta.url)
const { sockDir, sockPath } = socketPaths('tsrefs')
const slash = (p) => p.split('\\').join('/')

// ---------------------------------------------------------------- the project and the queries
function openProject(root) {
  const { Project, Node, SyntaxKind, ts } = createRequire(join(root, 'package.json'))('ts-morph')
  const configs = ['tsconfig.app.json', 'tsconfig.node.json'].map((c) => join(root, c))
  const project = new Project({ tsConfigFilePath: configs[0], skipFileDependencyResolution: true })
  project.addSourceFilesFromTsConfig(configs[1])
  const mtimes = new Map()
  const stamp = (p) => { try { return statSync(p).mtimeMs } catch {
    // best-effort: a file that cannot be stated has no stamp
    return null
  } }
  for (const sf of project.getSourceFiles()) mtimes.set(sf.getFilePath(), stamp(sf.getFilePath()))
  const configFiles = () => {
    const names = new Set()
    for (const c of configs) {
      const parsed = ts.getParsedCommandLineOfConfigFile(c, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })
      for (const f of parsed?.fileNames ?? []) names.add(resolve(f))
    }
    return names
  }
  // Bring the project up to date with the disk: changed files re-read, new files added, deleted ones dropped.
  function refresh() {
    let changed = 0
    for (const [p, old] of mtimes) {
      const now = stamp(p)
      const sf = project.getSourceFile(p)
      if (now === null) { if (sf) project.removeSourceFile(sf); mtimes.delete(p); changed += 1 }
      else if (now !== old) { sf?.refreshFromFileSystemSync(); mtimes.set(p, now); changed += 1 }
    }
    for (const p of configFiles()) {
      if (!mtimes.has(p) && !slash(p).includes('/node_modules/')) { project.addSourceFileAtPathIfExists(p); mtimes.set(p, stamp(p)); changed += 1 }
    }
    return changed
  }
  return { project, Node, SyntaxKind, refresh }
}

const USAGE = 'usage: tsrefs <Symbol>... [--find <regex>] [--in <file>] [--no-tests] | tsrefs --importers <file> [--no-tests]'

function runQuery(ctx, root, argv) {
  const { project, Node, SyntaxKind } = ctx
  const { values, bools, names, missing } = parseRefsArgs(argv, { valueFlags: ['--importers', '--in', '--find'], boolFlags: ['--no-tests'] })
  const { '--importers': importersOf, '--in': inFile, '--find': find } = values
  const noTests = Boolean(bools['--no-tests'])
  if (missing.length || (!importersOf && !find && !names.length)) return { code: 64, text: USAGE }
  const findRe = find === undefined ? null : findRegex(find)
  if (find !== undefined && !findRe) return { code: 64, text: `tsrefs: --find ${find} is not a valid regular expression` }
  const rel = (p) => slash(relative(root, p))
  const isTest = (p) => /\.test\.|\/tests?\/|Tests\//.test(slash(p))
  const keep = (p) => !slash(p).includes('/node_modules/') && !(noTests && isTest(p))
  const hint = '--in <file> or --no-tests'
  const testsNote = noTests ? ' (tests excluded)' : ''

  if (importersOf) {
    const sf = project.getSourceFile(resolve(root, importersOf))
    if (!sf) return { code: 1, text: `tsrefs: ${importersOf} is not in tsconfig.app.json/tsconfig.node.json` }
    const files = new Set()
    const base = slash(sf.getFilePath()).replace(/\.(ts|tsx)$/, '')
    for (const other of project.getSourceFiles()) {
      if (!keep(other.getFilePath())) continue
      const specs = [...other.getImportDeclarations(), ...other.getExportDeclarations()]
      if (specs.some((d) => d.getModuleSpecifierSourceFile?.() === sf)) { files.add(rel(other.getFilePath())); continue }
      for (const call of other.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const arg = call.getArguments()[0]
        if (call.getExpression().getKind() === SyntaxKind.ImportKeyword && Node.isStringLiteral(arg) && arg.getLiteralText().startsWith('.')
          && slash(resolve(other.getDirectory().getPath(), arg.getLiteralText())).replace(/\.(ts|tsx|js|mjs)$/, '') === base) files.add(rel(other.getFilePath()))
      }
    }
    const lines = [`${files.size} files import ${importersOf}${testsNote}:`, ...[...files].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).map((f) => `  ${f}`)]
    return renderSections([{ title: `--importers ${importersOf}`, code: 0, lines }], hint)
  }

  // Every exported declaration defined in its own file (re-exports are references, not definitions).
  const exported = (match) => {
    const decls = []
    for (const sf of project.getSourceFiles()) {
      const p = sf.getFilePath()
      if (slash(p).includes('/node_modules/') || (inFile && rel(p) !== inFile)) continue
      for (const [name, nodes] of sf.getExportedDeclarations()) {
        if (!match(name)) continue
        for (const n of nodes) if (n.getSourceFile() === sf) decls.push({ name, node: n })
      }
    }
    return decls
  }

  const findSection = () => {
    const rows = exported((name) => findRe.test(name)).filter(({ node }) => keep(node.getSourceFile().getFilePath()))
      .map(({ name, node }) => ({ name, where: `${rel(node.getSourceFile().getFilePath())}:${node.getStartLineNumber()}`, kind: node.getKindName() }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.where.localeCompare(b.where))
    if (!rows.length) return { title: `--find ${find}`, code: 1, lines: [`tsrefs: no exported name matches /${find}/i${inFile ? ` in ${inFile}` : ''}${testsNote}`] }
    return { title: `--find ${find}`, code: 0, lines: [`${rows.length} exported names match /${find}/i${testsNote}:`, ...rows.map((r) => `  ${r.name}  ${r.kind}  ${r.where}`)] }
  }

  const nameSection = (symbol) => {
    const decls = exported((name) => name === symbol).map((d) => d.node)
    if (!decls.length) return { title: symbol, code: 1, lines: [`tsrefs: no exported "${symbol}"${inFile ? ` in ${inFile}` : ''} (for a local, use rg)`] }
    const lines = []
    for (const d of decls) {
      const id = Node.hasName(d) ? d.getNameNode() : d
      lines.push(`definition: ${rel(d.getSourceFile().getFilePath())}:${d.getStartLineNumber()}  ${d.getKindName()}`)
      const byFile = new Map()
      for (const r of id.findReferencesAsNodes()) {
        const p = r.getSourceFile().getFilePath()
        if (!keep(p)) continue
        const line = r.getStartLineNumber()
        if (p === d.getSourceFile().getFilePath() && line === d.getStartLineNumber()) continue
        const text = splitLines(r.getSourceFile().getFullText())[line - 1].trim().slice(0, 140)
        if (!byFile.has(p)) byFile.set(p, [])
        byFile.get(p).push(`${line}: ${text}`)
      }
      const total = [...byFile.values()].reduce((n, l) => n + l.length, 0)
      lines.push(`${total} references in ${byFile.size} files${testsNote}:`)
      for (const [p, refs] of [...byFile].sort((a, b) => a[0].localeCompare(b[0]))) {
        lines.push(`  ${rel(p)}`)
        for (const l of refs) lines.push(`    ${l}`)
      }
    }
    return { title: symbol, code: 0, lines }
  }

  return renderSections([...(findRe ? [findSection()] : []), ...names.map(nameSection)], hint)
}

// ---------------------------------------------------------------- daemon and client
function daemon(root) {
  const loadStart = Date.now()
  const ctx = openProject(root)
  const loadMs = Date.now() - loadStart
  serve({
    name: 'tsrefs',
    sockDir,
    path: sockPath(root),
    handle: (argv) => {
      const t0 = Date.now()
      const changed = ctx.refresh()
      const res = runQuery(ctx, root, argv)
      res.text += `\n(tsrefs daemon: ${ctx.project.getSourceFiles().length} files, ${changed} re-read, ${Date.now() - t0} ms; loaded in ${(loadMs / 1000).toFixed(1)} s)`
      return res
    },
  })
}

async function main() {
  const start = bootstrap('tsrefs', daemon)
  if (!start) return
  const { argv, root } = start
  if (argv.includes('--no-daemon')) {
    const r = runQuery(openProject(root), root, argv.filter((a) => a !== '--no-daemon'))
    console.log(r.text); process.exit(r.code)
  }
  const path = sockPath(root)
  const r = await askOrStart({ tool: 'tsrefs', self: SELF, root, path, argv, tries: 240, progressSecs: 30, progressText: (n) => `tsrefs: loading the TypeScript project, ${n} s so far` })
  if (!r) { console.error(`tsrefs: the daemon did not start (see ${path.replace(/\.sock$/, '.log')})`); process.exit(2) }
  console.log(r.text); process.exit(r.code)
}
await main()
