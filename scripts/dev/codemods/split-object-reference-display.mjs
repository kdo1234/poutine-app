import { splitLines } from '../../lib/splitLines.mjs'
// Moves the display-side names of ObjectReferenceControls to ObjectReferenceDisplay in every importer (CFG-fix-7).
// Dry run by default; pass --apply to write.
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { readFileSync, writeFileSync } from 'node:fs'

const moved = new Set(['ObjectReferenceDisplay', 'ObjectReferenceDisplayField', 'ObjectReferenceChip', 'ReferenceResultList', 'ObjectReferenceOption', 'ObjectReferenceOpenHandler'])
const apply = process.argv.includes('--apply')
const files = splitLines(execFileSync(gitBin, ['ls-files', 'src', 'tests'], { encoding: 'utf8' })).filter((file) => /\.(ts|tsx)$/u.test(file))
const re = /^import (type )?\{([^}]*)\} from '(\.{1,2}\/(?:[\w./]*\/)?)ObjectReferenceControls(\.tsx?)?'$/gmu
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  const next = text.replace(re, (whole, typeOnly, list, prefix, ext) => {
    if (file.endsWith('ObjectReferenceControls.tsx') || file.endsWith('ObjectReferenceDisplay.tsx')) return whole
    const names = list.split(',').map((name) => name.trim()).filter(Boolean)
    const bare = (name) => name.replace(/^type /u, '')
    const go = names.filter((name) => moved.has(bare(name)))
    if (go.length === 0) return whole
    const stay = names.filter((name) => !moved.has(bare(name)))
    const lines = []
    if (stay.length) lines.push(`import ${typeOnly ?? ''}{ ${stay.join(', ')} } from '${prefix}ObjectReferenceControls${ext ?? ''}'`)
    lines.push(`import ${typeOnly ?? ''}{ ${go.join(', ')} } from '${prefix}ObjectReferenceDisplay${ext ?? ''}'`)
    return lines.join('\n')
  })
  if (next !== text) { console.log(apply ? 'rewrote' : 'would rewrite', file); if (apply) writeFileSync(file, next) }
}
