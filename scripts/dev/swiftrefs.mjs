#!/usr/bin/env node
import { splitLines } from '../lib/splitLines.mjs'
// scripts/dev/swiftrefs.mjs: exact Swift definitions and references through sourcekit-lsp (installed with Xcode),
// for plan agents, instead of several rg/read rounds.
//
//   node scripts/dev/swiftrefs.mjs <Symbol> [--package <dir>] [--no-tests]
//   node scripts/dev/swiftrefs.mjs A B C            each name in turn under a `== <Name>` header, the cap split fairly
//   node scripts/dev/swiftrefs.mjs --find <regex>   the symbols whose name matches the regex (case-insensitive), with kind
//                                                   and definition file:line, through sourcekit-lsp workspace/symbol
//
// Run it (node scripts/dev/swiftrefs.mjs) inside a worktree. It searches the SwiftPM packages that can see the symbol: by default every
// Mac-buildable package (swift/*, mac/BluetoothSyncHelper), or just --package <dir>. iOS-only packages (ios/*)
// need the iOS SDK, which sourcekit-lsp does not index on a Mac host: use rg there.
// The first call starts a daemon for the worktree that keeps one sourcekit-lsp per package running with its
// index; later calls tell it which .swift files changed since the last call and answer in about a second. The
// daemon exits after 30 idle minutes. Output is capped at ~6 KB.
import { spawn } from 'node:child_process'
import { sourcekitLspBin } from '../lib/systemBins.mjs'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { askOrStart, bootstrap, serve, socketPaths } from './daemon-lib.mjs'
import { findRegex, parseRefsArgs, renderSections } from './refs-sections.mjs'

const SELF = fileURLToPath(import.meta.url)
const PKGS = ['swift/PoutineSyncCore', 'swift/PoutineGitCore', 'swift/PoutineIndexCore', 'mac/BluetoothSyncHelper']
const { sockDir, sockPath } = socketPaths('swiftrefs')

// ---------------------------------------------------------------- one sourcekit-lsp per package
function swiftFiles(dir, out = new Map()) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.build' || e.name.startsWith('.')) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) swiftFiles(p, out)
    else if (e.name.endsWith('.swift')) { try { out.set(p, statSync(p).mtimeMs) } catch {
      // best-effort: a swift file that cannot be stated is not indexed
    } }
  }
  return out
}
function lspBin() {
  return process.env.POUTINE_SOURCEKIT_LSP || sourcekitLspBin
}

async function startLsp(pkgDir) {
  const proc = spawn(lspBin(), [], { cwd: pkgDir, stdio: ['pipe', 'pipe', 'ignore'] })
  let buf = Buffer.alloc(0), id = 0, lastProgress = Date.now()
  const waiting = new Map(), progress = new Set()
  proc.on('error', () => {
    for (const resolve of waiting.values()) resolve({ error: { message: 'sourcekit-lsp failed to start' } })
    waiting.clear()
  })
  proc.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    for (;;) {
      const h = buf.indexOf('\r\n\r\n'); if (h < 0) return
      const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, h).toString())[1])
      if (buf.length < h + 4 + len) return
      const msg = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString()); buf = buf.subarray(h + 4 + len)
      if (msg.id !== undefined && waiting.has(msg.id) && !msg.method) { waiting.get(msg.id)(msg); waiting.delete(msg.id) }
      else if (msg.method === '$/progress') {
        lastProgress = Date.now()
        const k = msg.params.value?.kind
        if (k === 'begin') progress.add(msg.params.token)
        if (k === 'end') progress.delete(msg.params.token)
      } else if (msg.id !== undefined && msg.method) send({ jsonrpc: '2.0', id: msg.id, result: null })
    }
  })
  const send = (m) => { const s = JSON.stringify(m); proc.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`) }
  const req = (method, params) => new Promise((res) => { const i = ++id; waiting.set(i, res); send({ jsonrpc: '2.0', id: i, method, params }) })
  const note = (method, params) => send({ jsonrpc: '2.0', method, params })
  // Indexing is done once no progress is open and none has arrived for 2 s (capped).
  const idle = (ms) => new Promise((res) => {
    const t0 = Date.now()
    const tick = setInterval(() => {
      if ((!progress.size && Date.now() - lastProgress > 2000) || Date.now() - t0 > ms) { clearInterval(tick); res() }
    }, 250)
  })
  await req('initialize', { processId: process.pid, rootUri: pathToFileURL(pkgDir).href,
    capabilities: { window: { workDoneProgress: true }, workspace: { didChangeWatchedFiles: { dynamicRegistration: true } } },
    initializationOptions: { backgroundIndexing: true } })
  note('initialized', {})
  await req('workspace/symbol', { query: '_' })
  await idle(180000)
  const files = swiftFiles(pkgDir)
  // Under load the progress stream can stay quiet for 2 s before indexing starts, so idle() returns early and
  // workspace/symbol answers nothing. Ready means a type declared in the package's own sources is found.
  const probe = (() => {
    for (const p of files.keys()) {
      const m = /^[^\S\r\n\u2028\u2029]*(?:public |internal |open |final )*(?:struct|class|enum|actor|protocol)\s+([A-Za-z_]\w*)/m.exec(readFileSync(p, 'utf8'))
      if (m) return m[1]
    }
    return null
  })()
  // Waits up to `capMs` for the probe type to show up; false means the index is still not answering.
  const waitReady = async (capMs) => {
    if (!probe) return true
    const t0 = Date.now()
    while (Date.now() - t0 < capMs) {
      const found = ((await req('workspace/symbol', { query: probe })).result || []).some((x) => x.name === probe)
      if (found) return true
      await new Promise((r) => setTimeout(r, 1000))
      await idle(10000)
    }
    return false
  }
  let ready = await waitReady(150000)
  // Tell the server which files changed, appeared or went away since the last call.
  async function refresh() {
    const now = swiftFiles(pkgDir), changes = []
    for (const [p, m] of now) { if (!files.has(p)) changes.push({ uri: pathToFileURL(p).href, type: 1 }); else if (files.get(p) !== m) changes.push({ uri: pathToFileURL(p).href, type: 2 }) }
    for (const p of files.keys()) if (!now.has(p)) changes.push({ uri: pathToFileURL(p).href, type: 3 })
    files.clear(); for (const [p, m] of now) files.set(p, m)
    if (changes.length) { note('workspace/didChangeWatchedFiles', { changes }); lastProgress = Date.now(); await idle(60000) }
    return changes.length
  }
  // A package that was still empty when asked is given the same wait again before a lookup may say "no symbol".
  const ensureReady = async () => { if (!ready) ready = await waitReady(150000); return ready }
  return { proc, req, note, refresh, ensureReady }
}

const USAGE = 'usage: swiftrefs <Symbol>... [--find <regex>] [--package <dir>] [--no-tests]'
const parse = (argv) => parseRefsArgs(argv, { valueFlags: ['--package', '--find'], boolFlags: ['--no-tests'] })
// LSP SymbolKind numbers, for --find rows.
const SYMBOL_KINDS = ['', 'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor', 'enum',
  'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array', 'object', 'key', 'null', 'enumMember',
  'struct', 'event', 'operator', 'typeParameter']
// workspace/symbol takes a fuzzy text query, not a regex: ask for the regex's longest literal word, then filter by the regex.
const literalOf = (source) => (source.replace(/\\./g, ' ').match(/[A-Za-z0-9_]+/g) || []).sort((a, b) => b.length - a.length)[0] || ''

// Argument errors, answered before any daemon or sourcekit-lsp starts.
function argumentProblem(argv) {
  const { values, names, missing } = parse(argv)
  const find = values['--find']
  if (missing.length || (!names.length && find === undefined)) return { code: 64, text: USAGE }
  if (find !== undefined && !findRegex(find)) return { code: 64, text: `swiftrefs: --find ${find} is not a valid regular expression` }
  if (find !== undefined && !literalOf(find)) return { code: 64, text: `swiftrefs: --find ${find} needs at least one letter, digit or _ for sourcekit-lsp to search for` }
  const onlyPkg = values['--package']
  if (onlyPkg && onlyPkg.startsWith('ios/')) return { code: 64, text: 'swiftrefs: ios/* packages need the iOS SDK, which sourcekit-lsp cannot index on a Mac host; use rg there' }
  return null
}
async function query(state, root, argv) {
  const bad = argumentProblem(argv)
  if (bad) return bad
  const { values, bools, names } = parse(argv)
  const onlyPkg = values['--package']; const find = values['--find']; const noTests = Boolean(bools['--no-tests'])
  const pkgs = (onlyPkg ? [onlyPkg] : PKGS).filter((p) => existsSync(join(root, p, 'Package.swift')))
  if (pkgs.length > 0 && !existsSync(lspBin())) {
    return { code: 1, text: `swiftrefs: sourcekit-lsp is not installed at ${lspBin()}` }
  }
  const rel = (p) => relative(root, p)
  const inRepo = (file) => file.startsWith(root + '/') && !file.includes('/.build/')
  const isTest = (file) => /\/Tests\//.test(file)
  const testsNote = noTests ? ' (tests excluded)' : ''
  const lineOf = (file, line) => { try { return splitLines(readFileSync(file, 'utf8'))[line].trim().slice(0, 140) } catch {
    // best-effort: a source line that cannot be read is blank
    return ''
  } }
  let changed = 0
  const clients = []
  for (const pkg of pkgs) {
    if (!state.has(pkg)) state.set(pkg, startLsp(join(root, pkg)))
    const c = await state.get(pkg)
    changed += await c.refresh()
    if (!(await c.ensureReady())) return { code: 1, text: `swiftrefs: sourcekit-lsp has not finished indexing ${pkg} (it answers no symbol yet); ask again in a minute, under load a cold index takes longer` }
    clients.push([pkg, c])
  }

  const findSection = async () => {
    const re = findRegex(find), rows = new Map()
    for (const [, c] of clients) {
      for (const s of (await c.req('workspace/symbol', { query: literalOf(find) })).result || []) {
        const file = fileURLToPath(s.location.uri)
        if (!inRepo(file) || (noTests && isTest(file)) || !re.test(s.name)) continue
        const where = `${rel(file)}:${s.location.range.start.line + 1}`
        rows.set(`${s.name} ${where}`, { name: s.name, where, kind: SYMBOL_KINDS[s.kind] || `kind ${s.kind}` })
      }
    }
    const sorted = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.where.localeCompare(b.where))
    if (!sorted.length) return { title: `--find ${find}`, code: 1, lines: [`swiftrefs: no Swift symbol matches /${find}/i in ${pkgs.join(', ')}${testsNote}`] }
    return { title: `--find ${find}`, code: 0, lines: [`${sorted.length} Swift symbols match /${find}/i${testsNote}:`, ...sorted.map((r) => `  ${r.name}  ${r.kind}  ${r.where}`)] }
  }

  const nameSection = async (symbol) => {
    const lines = [], seen = new Set()
    for (const [pkg, c] of clients) {
      const syms = ((await c.req('workspace/symbol', { query: symbol })).result || []).filter((s) => s.name === symbol || s.name.startsWith(symbol + '('))
      for (const s of syms) {
        const file = fileURLToPath(s.location.uri)
        if (!inRepo(file)) continue
        const key = `${file}:${s.location.range.start.line}`
        if (seen.has(key)) continue
        seen.add(key)
        c.note('textDocument/didOpen', { textDocument: { uri: s.location.uri, languageId: 'swift', version: Date.now(), text: readFileSync(file, 'utf8') } })
        const refs = ((await c.req('textDocument/references', { textDocument: { uri: s.location.uri }, position: s.location.range.start, context: { includeDeclaration: false } })).result || [])
        c.note('textDocument/didClose', { textDocument: { uri: s.location.uri } })
        const byFile = new Map()
        for (const r of refs) {
          const f = fileURLToPath(r.uri)
          if (f.includes('/.build/') || (noTests && isTest(f))) continue
          if (!byFile.has(f)) byFile.set(f, new Set())
          byFile.get(f).add(r.range.start.line)
        }
        const total = [...byFile.values()].reduce((n, l) => n + l.size, 0)
        lines.push(`definition: ${rel(file)}:${s.location.range.start.line + 1}  ${s.name} (seen from ${pkg})`)
        lines.push(`${total} references in ${byFile.size} files${testsNote}:`)
        for (const [f, refLines] of [...byFile].sort((a, b) => a[0].localeCompare(b[0]))) {
          lines.push(`  ${rel(f)}`)
          for (const l of [...refLines].sort((a, b) => a - b)) lines.push(`    ${l + 1}: ${lineOf(f, l)}`)
        }
      }
    }
    if (!seen.size) return { title: symbol, code: 1, lines: [`swiftrefs: no Swift symbol "${symbol}" in ${pkgs.join(', ')} (for locals, text or ios/*, use rg)`] }
    return { title: symbol, code: 0, lines }
  }

  const sections = []
  if (find !== undefined) sections.push(await findSection())
  for (const n of names) sections.push(await nameSection(n))
  const res = renderSections(sections, '--package or --no-tests')
  // A single miss prints only its message, as before; anything answered carries the daemon line.
  if (sections.length > 1 || res.code === 0) res.text += `\n(swiftrefs daemon: ${pkgs.length} package(s), ${changed} file change(s) re-indexed)`
  return res
}

// ---------------------------------------------------------------- daemon and client
function daemon(root) {
  const state = new Map()
  serve({
    name: 'swiftrefs',
    sockDir,
    path: sockPath(root),
    // Test hook: POUTINE_SWIFTREFS_FAKE_STARTUP_MS delays listening, standing in for a cold sourcekit-lsp index.
    listenDelayMs: Number(process.env.POUTINE_SWIFTREFS_FAKE_STARTUP_MS ?? 0),
    handle: async (argv) => {
      const t0 = Date.now()
      const res = await query(state, root, argv)
      res.text += ` ${((Date.now() - t0) / 1000).toFixed(1)} s`
      return res
    },
    // best-effort: stopping an index process that has already exited
    cleanup: () => { for (const p of state.values()) p.then((c) => c.proc.kill('SIGKILL')).catch(() => {}) },
  })
}
async function main() {
  const start = bootstrap('swiftrefs', daemon)
  if (!start) return
  const { argv, root } = start
  const bad = argumentProblem(argv)
  if (bad) { console.error(bad.text); process.exit(bad.code) }
  const path = sockPath(root)
  // A cold daemon indexes every package before it answers (up to 5 minutes): say what it is doing meanwhile.
  const onlyPkg = parse(argv).values['--package']
  const names = onlyPkg ? [onlyPkg] : PKGS.filter((p) => existsSync(join(root, p, 'Package.swift')))
  const r = await askOrStart({
    tool: 'swiftrefs', self: SELF, root, path, argv, tries: 600,
    progressSecs: Number(process.env.POUTINE_SWIFTREFS_PROGRESS_SECS ?? 30),
    progressText: (n) => `swiftrefs: starting sourcekit-lsp for ${names.join(', ') || 'the packages'}, ${n} s so far`,
  })
  if (!r) { console.error(`swiftrefs: the daemon did not answer (see ${path.replace(/\.sock$/, '.log')})`); process.exit(2) }
  console.log(r.text); process.exit(r.code)
}
await main()
