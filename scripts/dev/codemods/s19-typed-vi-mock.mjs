// One-shot: `importOriginal<typeof import('x')>()` is a partial Semgrep parse.
// The typed form is `vi.mock(import('x'), async (importOriginal) => …)`, which
// checks the stub against the module. Run once from the repo root. Idempotent.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const roots = ['src', 'electron', 'scripts', 'tests']
const generic = /importOriginal<typeof import\((['"])([^'"]+)\1\)>\(\)/g
const call = /vi\.(mock|doMock)\((['"])([^'"]+)\2,\s*async\s*\(importOriginal\)/g

function filesUnder(dir, out) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) filesUnder(path, out)
    else if (/\.(?:ts|tsx)$/u.test(name)) out.push(path)
  }
  return out
}

const files = roots.flatMap((root) => filesUnder(root, []))
let changed = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  if (!generic.test(text)) {
    generic.lastIndex = 0
    continue
  }
  generic.lastIndex = 0
  const specs = new Set([...text.matchAll(generic)].map((match) => match[2]))
  let next = text.replace(generic, 'importOriginal()')
  next = next.replace(call, (whole, kind, quote, spec) => {
    if (!specs.has(spec)) return whole
    return `vi.${kind}(import(${quote}${spec}${quote}), async (importOriginal)`
  })
  if (next === text) throw new Error(`typed vi.mock rewrite missed ${file}`)
  if (/importOriginal<typeof import\(/u.test(next)) throw new Error(`generic importOriginal remains in ${file}`)
  writeFileSync(file, next)
  changed += 1
  console.log(file)
}
console.log(changed === 0 ? 'nothing to rewrite' : `rewrote ${changed}`)
