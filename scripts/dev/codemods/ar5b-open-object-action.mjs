// AR-5b codemod: a component that reads `openObjectReference` from useNavigation() runs `object.open` through
// `navActions` instead (`openObjectAction(navActions, request, mode)`). Dry run by default; `--apply` writes.
// Bare (non-call) uses are listed for a hand edit.
import fs from 'node:fs'
import path from 'node:path'

const apply = process.argv.includes('--apply')
const files = process.argv.slice(2).filter((a) => !a.startsWith('--'))
for (const file of files) {
  let s = fs.readFileSync(file, 'utf8')
  const before = s
  // Destructure from useNavigation: swap the name for navActions (or drop it when navActions is already there).
  s = s.replace(/const \{([^}]*)\} = useNavigation\(\)/g, (whole, inner) => {
    if (!/\bopenObjectReference\b/.test(inner)) return whole
    const hasNav = /\bnavActions\b/.test(inner)
    const next = hasNav ? inner.replace(/\s*\bopenObjectReference\b,?/, '') : inner.replace(/\bopenObjectReference\b/, 'navActions')
    return `const {${next}} = useNavigation()`
  })
  s = s.replace(/\bopenObjectReference\(/g, 'openObjectAction(navActions, ')
  s = s.replace(/(\[[^\]\n]*)\bopenObjectReference\b([^\]\n]*\])/g, (_m, a, b) => `${a}navActions${b}`)
  if (s === before) continue
  const rel = path.relative(path.dirname(file), 'src/app/actions/objectActions').replace(/^(?!\.)/, './')
  const existing = new RegExp(`import \\{([^}]*)\\} from '${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`)
  if (existing.test(s)) s = s.replace(existing, (_m, names) => `import {${names.trimEnd()}, openObjectAction } from '${rel}'`)
  else s = s.replace(/^(import [^\n]*\n)(?!import)/m, `$1import { openObjectAction } from '${rel}'\n`)
  const bare = (s.match(/^.*$/gm) ?? []).map((l, i) => [i + 1, l]).filter(([, l]) => /\bopenObjectReference\b/.test(l))
  console.log(`${apply ? 'apply' : 'dry'} ${file}${bare.length ? ` bare:${bare.map(([n]) => n).join(',')}` : ''}`)
  if (apply) fs.writeFileSync(file, s)
}
