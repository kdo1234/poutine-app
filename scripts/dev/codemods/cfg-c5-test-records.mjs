// C5: wraps test-fixture record literals that the required defaulted fields broke:
//   const t: TaskRecord = { ... }  ->  const t: TaskRecord = recordWithDefaults('task', { ... })
// usage: node c5-test-record-codemod.mjs <repoRoot> [--dry-run]. Prints wrapped count and what it left. Test files only.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'
const root = path.resolve(process.argv[2]); const dry = process.argv.includes('--dry-run')
const ts = createRequire(path.join(root, 'package.json'))('typescript')
const project = process.argv.find((a) => a.startsWith('--project='))?.slice(10) ?? 'tsconfig.app.json'
const cfg = ts.getParsedCommandLineOfConfigFile(path.join(root, project), { noEmit: true, incremental: false, composite: false }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(d.messageText) } })
const prog = ts.createProgram(cfg.fileNames, cfg.options); const ck = prog.getTypeChecker()
const isTest = (f) => /\.test\.tsx?$|\/src\/test\//u.test(f)
const codes = new Set([2322, 2345, 2739, 2741, 2740, 1360])
const edits = new Map(); let left = 0
const kindOfType = (t) => { const names = (t.isUnion() ? t.types : [t]).map((x) => /^([A-Z][a-z]+)Record$/u.exec(x.aliasSymbol?.name ?? x.symbol?.name ?? '')?.[1]).filter(Boolean); return names.length === 1 ? names[0].toLowerCase() : null }
const tokenAt = (sf, pos) => { let n = sf; for (;;) { const c = ts.forEachChild(n, (x) => (x.getStart(sf) <= pos && pos < x.end ? x : undefined)); if (!c) return n; n = c } }
function literalsUnder(node) { const out = []; const w = (n) => { if (ts.isObjectLiteralExpression(n)) { out.push(n); return } ts.forEachChild(n, w) }; w(node); return out }
for (const sf of prog.getSourceFiles()) {
  if (!sf.fileName.startsWith(root) || !isTest(sf.fileName)) continue
  for (const d of prog.getSemanticDiagnostics(sf)) {
    if (!codes.has(d.code) || d.start === undefined) continue
    let n = tokenAt(sf, d.start); let found = null
    const msgKind = /to (?:parameter of )?type '([A-Z][a-z]+)Record'/u.exec(ts.flattenDiagnosticMessageText(d.messageText, ' '))?.[1]?.toLowerCase() ?? null
    for (let up = n; up && !found; up = up.parent) {
      for (const lit of [up, ...(ts.isVariableDeclaration(up) && up.initializer ? [up.initializer] : []), ...(ts.isCallExpression(up) ? up.arguments : [])]) {
        for (const l of ts.isObjectLiteralExpression(lit) ? [lit] : literalsUnder(lit)) {
          const ct = ck.getContextualType(l)
          // A literal passed where a union of records is wanted: its id literal or its first-name field says the kind.
          const idProp = l.properties.find((x) => x.name?.getText(sf) === 'id')
          const idKind = idProp && ts.isPropertyAssignment(idProp) && ts.isStringLiteralLike(idProp.initializer) ? /^([a-z]+)_/u.exec(idProp.initializer.text)?.[1] : null
          const named = l.properties.some((x) => x.name?.getText(sf) === 'firstName') ? 'person' : null
          const kind = (ct && kindOfType(ct)) ?? (ct && ck.typeToString(ct).includes('WorkspaceObject') ? idKind ?? named : null) ?? (ct && /Record/u.test(ck.typeToString(ct)) ? idKind ?? named : null) ?? msgKind
          if (kind && l.parent && !(ts.isCallExpression(l.parent) && l.parent.expression.getText(sf) === 'recordWithDefaults')) { found = { l, kind }; break }
        }
        if (found) break
      }
      if (ts.isStatement(up)) break
    }
    if (!found) {
      // A helper or a local: `const p = {...}` or `function p() { return {...} }` passed where a record is wanted.
      const m = /([A-Z][a-z]+)Record\b/u.exec(ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/^.*?to (parameter of )?type/su, ''))
      let sym = ck.getSymbolAtLocation(n)
      const call = ts.isIdentifier(n) ? null : n
      if (call && ts.isCallExpression(call)) sym = ck.getSymbolAtLocation(call.expression)
      const decl = sym?.valueDeclaration; let lit = null
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) {
        const i = decl.initializer
        if (ts.isObjectLiteralExpression(i)) lit = i
        else if (ts.isArrowFunction(i)) lit = ts.isParenthesizedExpression(i.body) && ts.isObjectLiteralExpression(i.body.expression) ? i.body.expression : null
      } else if (decl && ts.isFunctionDeclaration(decl) && decl.body) {
        const r = decl.body.statements.find(ts.isReturnStatement); if (r?.expression && ts.isObjectLiteralExpression(r.expression)) lit = r.expression
      }
      const dsf = decl?.getSourceFile()
      if (m && lit && dsf && isTest(dsf.fileName)) {
        if (!edits.has(dsf.fileName)) edits.set(dsf.fileName, new Map())
        edits.get(dsf.fileName).set(lit.getStart(dsf), { start: lit.getStart(dsf), end: lit.end, kind: m[1].toLowerCase() })
      } else if (m && (ts.isIdentifier(n) || ts.isCallExpression(n)) && !ck.isArrayType(ck.getTypeAtLocation(n)) && n.parent && !ts.isVariableDeclaration(n.parent) && !ts.isPropertyAssignment(n.parent)) {
        // The argument itself: wrap it where it is passed.
        if (!edits.has(sf.fileName)) edits.set(sf.fileName, new Map())
        edits.get(sf.fileName).set(n.getStart(sf), { start: n.getStart(sf), end: n.end, kind: m[1].toLowerCase() })
      } else left++
      continue
    }
    if (!edits.has(sf.fileName)) edits.set(sf.fileName, new Map())
    edits.get(sf.fileName).set(found.l.getStart(sf), { start: found.l.getStart(sf), end: found.l.end, kind: found.kind })
  }
}
let wrapped = 0
for (const [file, m] of edits) {
  let text = fs.readFileSync(file, 'utf8')
  const list = [...m.values()].sort((a, b) => b.start - a.start)
  for (const e of list) { text = `${text.slice(0, e.start)}recordWithDefaults('${e.kind}', ${text.slice(e.start, e.end)})${text.slice(e.end)}`; wrapped++ }
  if (!/\brecordWithDefaults\b.*from/u.test(text)) { const rel = path.relative(path.dirname(file), path.join(root, 'src/domain/newRecord')).replace(/^(?!\.)/u, './'); text = `import { recordWithDefaults } from '${rel}'\n${text}` }
  if (!dry) fs.writeFileSync(file, text)
}
console.log(JSON.stringify({ wrapped, files: edits.size, left }))
