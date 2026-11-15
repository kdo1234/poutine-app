// Guard part 2 (docs/design/action-registry.md "The guard"): a handler a register*(...) call registers as an action
// is never also passed as a JSX prop value, an object key value (a bag or context field) anywhere in src/.
// A callback built by shellCallbacks(actions) is a different expression and is allowed.
// Usage: node scripts/dev/action-handler-leaks.mjs [--json]
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const REGISTRATION_FILE = 'src/app/AppShellInner.tsx'
// Handler symbols that may also be passed on, each with its reason. Empty today.
export const ALLOWED = {}

const parse = (name, source) => ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const isRegisterCall = (node) => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^register[A-Za-z]*Actions?$/.test(node.expression.text)
const isRef = (e) => ts.isIdentifier(e) || (ts.isPropertyAccessExpression(e) && isRef(e.expression))

// The symbol a handler expression names: `x`, `comp.x`, or the callee of `() => x(...)` / `(a) => await x(a)`.
export function handlerSymbol(expr) {
  let e = expr
  while (ts.isParenthesizedExpression(e)) e = e.expression
  if (isRef(e)) return e.getText()
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) {
    let body = e.body
    if (ts.isBlock(body)) {
      if (body.statements.length !== 1) return null
      const st = body.statements[0]
      if (!ts.isReturnStatement(st) && !ts.isExpressionStatement(st)) return null
      body = st.expression
    }
    while (body && (ts.isParenthesizedExpression(body) || ts.isAwaitExpression(body) || ts.isVoidExpression(body))) body = body.expression
    if (body && ts.isCallExpression(body) && isRef(body.expression)) return body.expression.getText()
  }
  return null
}

/** Map handler symbol -> the registered key it serves, from the object literals handed to register*Actions(...) in one source. */
export function registeredHandlers(source, fileName = REGISTRATION_FILE, sf = parse(fileName, source)) {
  const map = new Map()
  const registrations = new Set()
  const visit = (node) => {
    if (isRegisterCall(node)) {
      for (const arg of node.arguments) {
        if (!ts.isObjectLiteralExpression(arg)) continue
        registrations.add(arg)
        for (const p of arg.properties) {
          const key = ts.isShorthandPropertyAssignment(p) ? p.name.text : p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null
          const sym = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) ? handlerSymbol(p.initializer) : null
          if (key && sym && !(sym in ALLOWED)) map.set(sym, key)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { map, registrations }
}

const symbolAt = (checker, node) => {
  const sym = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)
  return sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym
}
// The identifier a reference expression resolves through: `x`, or `y` of `comp.y`.
const refName = (e) => (ts.isIdentifier(e) ? e : e.name)

/** Map the declaration symbol of each handler registered in `sf` to its key, resolved by the checker. */
function registeredSymbols(checker, sf) {
  const map = new Map()
  const visit = (node) => {
    if (isRegisterCall(node)) {
      for (const arg of node.arguments) {
        if (!ts.isObjectLiteralExpression(arg)) continue
        for (const p of arg.properties) {
          const text = ts.isShorthandPropertyAssignment(p) ? p.name.text : ts.isPropertyAssignment(p) ? handlerSymbol(p.initializer) : null
          const key = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null
          if (!key || !text || text in ALLOWED) continue
          let node = ts.isShorthandPropertyAssignment(p) ? p.name : null
          if (!node) {
            let e = p.initializer
            for (;;) {
              while (ts.isParenthesizedExpression(e)) e = e.expression
              if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) { e = ts.isBlock(e.body) ? (e.body.statements[0].expression ?? e.body.statements[0]) : e.body; while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isVoidExpression(e)) e = e.expression; e = e.expression; continue }
              break
            }
            node = refName(e)
          }
          const sym = symbolAt(checker, node)
          if (sym) map.set(sym, { key, text })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return map
}

/** Every place in `program` where a registered handler's own declaration is a prop value or object key value. */
export function findLeaksInProgram(program, registrationFile = REGISTRATION_FILE) {
  const checker = program.getTypeChecker()
  const regSf = program.getSourceFiles().find((f) => f.fileName.endsWith(registrationFile))
  const map = registeredSymbols(checker, regSf)
  const leaks = []
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes('node_modules') || /\.(test|testkit)\.tsx?$/.test(sf.fileName)) continue
    const name = relative(process.cwd(), sf.fileName)
    const registrations = new Set()
    if (sf === regSf) {
      const mark = (n) => { if (isRegisterCall(n)) for (const a of n.arguments) if (ts.isObjectLiteralExpression(a)) registrations.add(a); ts.forEachChild(n, mark) }
      mark(sf)
    }
    const report = (expr, where, node) => {
      let e = expr
      while (ts.isParenthesizedExpression(e)) e = e.expression
      if (!isRef(e)) return
      const hit = map.get(symbolAt(checker, refName(e)))
      if (!hit) return
      leaks.push({ file: name, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, symbol: e.getText(), id: hit.key, where })
    }
    const visit = (node) => {
      if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) report(node.initializer.expression, 'prop', node)
      else if (ts.isPropertyAssignment(node) && !registrations.has(node.parent)) report(node.initializer, 'key', node)
      else if (ts.isShorthandPropertyAssignment(node) && !registrations.has(node.parent)) report(node.name, 'key', node)
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return { leaks, handlers: map.size }
}

/** The same check over in-memory files ([{name, source}], paths relative to the cwd) for tests. */
export function findHandlerLeaks(files, registrationFile = REGISTRATION_FILE) {
  const abs = new Map(files.map((f) => [resolve(f.name), f.source]))
  const options = { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, noLib: true, types: [], noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true }
  const host = ts.createCompilerHost(options)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (f) => abs.has(resolve(f)) || fileExists(f)
  host.readFile = (f) => abs.get(resolve(f)) ?? readFile(f)
  host.getSourceFile = (f, lang) => (abs.has(resolve(f)) ? ts.createSourceFile(f, abs.get(resolve(f)), lang, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS) : getSourceFile(f, lang))
  return findLeaksInProgram(ts.createProgram([...abs.keys()], options, host), registrationFile).leaks
}

/** One program over the src tsconfig (tsconfig.app.json), built once per scan. */
export function scanSrc() {
  const cfg = ts.getParsedCommandLineOfConfigFile('tsconfig.app.json', { noEmit: true, incremental: false, tsBuildInfoFile: undefined }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')) } })
  return findLeaksInProgram(ts.createProgram({ rootNames: cfg.fileNames, options: cfg.options }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = scanSrc()
  if (process.argv.includes('--json')) console.log(JSON.stringify(r))
  else { console.log(`handlers ${r.handlers} leaks ${r.leaks.length}`); for (const l of r.leaks.slice(0, 30)) console.log(`${l.file}:${l.line} ${l.symbol} (${l.id}) as ${l.where}`) }
}
