// Point test git spawns at scripts/lib/gitBin.mjs. Leaves assertion strings that name /usr/bin/git.
// Dry run prints the files. Pass --write to edit them.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { splitLines } from '../../lib/splitLines.mjs'

const root = process.cwd()
const write = process.argv.includes('--write')
const call = /(spawnSync|spawn|execFileSync|execFile)\('\/usr\/bin\/git'/g
const skip = new Set([
  'scripts/dev/codemods/win-git-bin.mjs',
])

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.build' || name === 'DerivedData') continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, out)
    else if (/\.(?:test|e2e)\.[cm]?[jt]sx?$/.test(name) || /(?:Factory|gitText)\.ts$/.test(name)) out.push(path)
  }
  return out
}

function importLine(file) {
  const from = relative(dirname(file), join(root, 'scripts/lib/gitBin.mjs')).split('\\').join('/')
  const spec = from.startsWith('.') ? from : `./${from}`
  return `import { gitBin } from '${spec}'`
}

const changed = []
for (const file of walk(root)) {
  const rel = relative(root, file).split('\\').join('/')
  if (skip.has(rel)) continue
  const source = readFileSync(file, 'utf8')
  if (!call.test(source)) continue
  call.lastIndex = 0
  let next = source.replace(call, '$1(gitBin')
  if (!/\bgitBin\b/.test(source)) {
    const lines = splitLines(next)
    let at = 0
    for (let i = 0; i < lines.length; i += 1) if (lines[i].startsWith('import ')) at = i + 1
    lines.splice(at, 0, importLine(file))
    next = lines.join('\n')
  }
  if (next === source) continue
  changed.push(rel)
  if (write) writeFileSync(file, next.endsWith('\n') ? next : `${next}\n`)
}
console.log(`${write ? 'wrote' : 'would write'} ${changed.length}`)
for (const file of changed) console.log(file)
