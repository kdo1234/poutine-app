#!/usr/bin/env node
// Lists every empty module-level `new Map()` / `new Set()` in src/ and electron/ (tests excluded) as
// file:line name. `--json` prints entries; the guard test src/tests/moduleMapCensus.test.ts imports `moduleMapSites`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const skip = (file) => {
  const f = file.split(path.sep).join('/')
  return /\.(test|spec)\.tsx?$/.test(f) || f.endsWith('.d.ts') || f.includes('/tests/') || f.includes('/test/') || f.includes('/__tests__/')
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !skip(p)) out.push(p)
  }
  return out
}

function isEmptyCollection(init) {
  if (!init) return false
  let node = init
  while (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression
  return ts.isNewExpression(node) && ts.isIdentifier(node.expression)
    && (node.expression.text === 'Map' || node.expression.text === 'Set')
    && (node.arguments?.length ?? 0) === 0
}

export function moduleMapSites(base = root) {
  const sites = []
  for (const top of ['src', 'electron']) {
    const dir = path.join(base, top)
    if (!fs.existsSync(dir)) continue
    for (const file of walk(dir, [])) {
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      for (const st of source.statements) {
        if (!ts.isVariableStatement(st)) continue
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !isEmptyCollection(d.initializer)) continue
          const line = source.getLineAndCharacterOfPosition(d.getStart()).line + 1
          sites.push({ file: path.relative(base, file).split(path.sep).join('/'), name: d.name.text, line })
        }
      }
    }
  }
  return sites.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sites = moduleMapSites()
  if (process.argv.includes('--json')) console.log(JSON.stringify(sites, null, 1))
  else for (const s of sites) console.log(`${s.file}:${s.line} ${s.name}`)
  console.error(`${sites.length} sites`)
}
