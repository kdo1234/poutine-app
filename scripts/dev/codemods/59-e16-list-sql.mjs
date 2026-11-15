#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
/**
 * E16 step 2: each kind's entry of the listSqlExtensions literal moves, unchanged, to
 * src/services/readModel/kindListSql/<kind>.listSql.ts with a sibling test. The helper
 * projectActiveAncestorRaws (project only) moves with project's entry. Dry run by default; --write applies.
 * The literal in listSqlExtensions.ts is then removed by hand (chat stays).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'services', 'readModel')
const write = process.argv.includes('--write')
const srcPath = path.join(dir, 'listSqlExtensions.ts')
const src = fs.readFileSync(srcPath, 'utf8')
const sf = ts.createSourceFile(srcPath, src, ts.ScriptTarget.Latest, true)
const cap = (s) => s[0].toUpperCase() + s.slice(1)
const used = (text, local) => new RegExp(`(?<![\\w$.])${local.replace(/\$/g, '\\$')}(?![\\w$])`).test(text)

const imports = []
let literal
let ancestorFn = ''
for (const stmt of sf.statements) {
  if (ts.isImportDeclaration(stmt)) {
    const from = stmt.moduleSpecifier.getText().slice(1, -1)
    const nb = stmt.importClause?.namedBindings
    const entries = nb && ts.isNamedImports(nb) ? nb.elements.map((el) => ({ text: el.getText().replace(/^type /, ''), local: el.name.getText(), typeOnly: el.isTypeOnly || !!stmt.importClause.isTypeOnly })) : []
    imports.push({ from, entries })
  } else if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations[0].name.getText() === 'listSqlExtensions') {
    literal = stmt.declarationList.declarations[0].initializer
  } else if (ts.isFunctionDeclaration(stmt) && stmt.name?.getText() === 'projectActiveAncestorRaws') {
    ancestorFn = src.slice(stmt.getFullStart(), stmt.getEnd()).trim()
  }
}
const names = (obj) => (obj && ts.isObjectLiteralExpression(obj) ? obj.properties.map((p) => p.name?.getText().replace(/^['"]|['"]$/g, '')).filter(Boolean) : [])
let count = 0
for (const prop of literal.properties) {
  const kind = prop.name.getText()
  if (kind === 'chat') continue
  const init = prop.initializer
  const body = splitLines(init.getText()).map((line, i) => (i === 0 ? line : line.replace(/^  /, ''))).join('\n')
  const text = body + (kind === 'project' ? `\n\n${ancestorFn.replace(/^function/, 'function')}` : '')
  const modImports = []
  for (const m of imports) {
    if (m.from === './listSqlExtensionTypes') continue
    const entries = m.entries.filter((e) => used(text, e.local))
    if (entries.length) modImports.push(`import { ${entries.map((e) => `${e.typeOnly ? 'type ' : ''}${e.text}`).join(', ')} } from '${m.from.replace(/^\.\//, '../')}'`)
  }
  const id = `${kind}ListSql`
  const topKeys = names(init)
  const filterNames = names(init.properties.find((p) => p.name?.getText() === 'filters')?.initializer)
  const columnNames = names(init.properties.find((p) => p.name?.getText() === 'computedColumns')?.initializer)
  const header = `// ${cap(kind)}'s list SQL. READ-4: SQL stays under src/services/readModel. Names only ${kind} (KIND-2).`
  const file = `${header}\n${modImports.join('\n')}\nimport type { ListSqlExtension } from '../listSqlExtensionTypes'\n\nexport const ${id} = ${body.replace(/\n\}$/, '\n}')} satisfies ListSqlExtension<'${kind}'>${kind === 'project' ? `\n\n${ancestorFn}` : ''}\n`
  const test = `import { describe, expect, it } from 'vitest'\nimport { ${id} } from './${kind}.listSql'\n\ndescribe('${kind} list SQL', () => {\n  it("the extension's filters and columns are declared", () => {\n    expect(Object.keys(${id}).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))).toEqual(${JSON.stringify([...topKeys].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)))})\n    expect(Object.keys(${id}.filters ?? {}).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))).toEqual(${JSON.stringify([...filterNames].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)))})\n    expect(Object.keys(${id}.computedColumns ?? {}).sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0))).toEqual(${JSON.stringify([...columnNames].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)))})\n  })\n})\n`
  console.log(`${kind}: ${file.length} bytes, imports ${modImports.length}`)
  count += 1
  if (write) {
    fs.mkdirSync(path.join(dir, 'kindListSql'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'kindListSql', `${kind}.listSql.ts`), file)
    fs.writeFileSync(path.join(dir, 'kindListSql', `${kind}.listSql.test.ts`), test)
  }
}
console.log(`${count} modules`)
