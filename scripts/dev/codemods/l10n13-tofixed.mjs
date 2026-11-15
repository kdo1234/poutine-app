// L10N-13 codemod: `<expr>.toFixed(n)` in .tsx display code becomes `formatNumber(<expr>, n)`
// (src/domain/appLocale.ts); SVG path data and CSS variables (--svg lines listed below) become
// `svgNumber(<expr>, n)`, the locale-independent form in src/learn/viz/svgNumber.ts.
// Dry run by default; --apply writes. Usage: node l10n13-tofixed.mjs [--apply] <files...>
import { readFileSync, writeFileSync } from 'node:fs'
import { relative, dirname, resolve } from 'node:path'
import ts from 'typescript'

const apply = process.argv.includes('--apply')
const files = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const svgLine = /(?:'[ML]'\s*:\s*'L'|\? 'M' : 'L')|'--learn-recall'/u
let total = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const edits = []
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'toFixed') {
      const line = text.slice(text.lastIndexOf('\n', node.getStart()) + 1, text.indexOf('\n', node.getStart()))
      const fn = svgLine.test(line) ? 'svgNumber' : 'formatNumber'
      const receiver = node.expression.expression.getText()
      const args = node.arguments.length ? node.arguments.map((arg) => arg.getText()).join(', ') : '0'
      edits.push({ start: node.getStart(), end: node.getEnd(), fn, text: `${fn}(${receiver}, ${args})` })
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!edits.length) continue
  let next = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
  const rel = (target) => { const r = relative(dirname(file), resolve(target)).replace(/\.ts$/u, ''); return r.startsWith('.') ? r : `./${r}` }
  const imports = []
  if (edits.some((edit) => edit.fn === 'formatNumber')) imports.push(`import { formatNumber } from '${rel('src/domain/appLocale.ts')}'`)
  if (edits.some((edit) => edit.fn === 'svgNumber')) imports.push(`import { svgNumber } from '${rel('src/learn/viz/svgNumber.ts')}'`)
  const firstImport = /^import [^\n]*\n/mu.exec(next)
  const at = firstImport ? firstImport.index + firstImport[0].length : 0
  next = next.slice(0, at) + imports.join('\n') + '\n' + next.slice(at)
  total += edits.length
  console.log(`${apply ? 'rewrote' : 'would rewrite'} ${file}: ${edits.length}`)
  if (apply) writeFileSync(file, next)
}
console.log(`${total} call(s)`)
