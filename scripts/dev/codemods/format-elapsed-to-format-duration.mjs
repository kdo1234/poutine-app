#!/usr/bin/env node
// Moves every formatElapsedTime caller onto formatDuration (src/domain/appLocale.ts, milliseconds in).
// Usage: node scripts/dev/codemods/format-elapsed-to-format-duration.mjs [--apply]
import { readFileSync, writeFileSync } from 'node:fs'

const apply = process.argv.includes('--apply')
const files = [
  ['src/components/JobsPanel.tsx', '../domain/appLocale'],
  ['src/components/ModelInfoPanel.tsx', '../domain/appLocale'],
  ['src/eval/taskEvalFiles.ts', '../domain/appLocale'],
  ['src/eval/taskEvalHelpers.tsx', '../domain/appLocale'],
  ['src/eval/useTaskEval.tsx', '../domain/appLocale'],
]
for (const [file, from] of files) {
  let text = readFileSync(file, 'utf8')
  const before = text
  // drop the name from the taskEvalFiles import (single or multi line)
  text = text.replace(/\bformatElapsedTime,\s*/g, (m, offset) => (text.slice(0, offset).lastIndexOf('import') > text.slice(0, offset).lastIndexOf('\n\n') ? '' : m))
  text = text.replace(/,\s*formatElapsedTime(?=\s*[}\n])/g, '')
  text = text.replace(/\bformatElapsedTime\(/g, 'formatDuration(')
  if (text === before) continue
  const existing = text.match(new RegExp(`import \\{([^}]*)\\} from '${from.replace(/\./g, '\\.')}'`))
  if (existing) text = text.replace(existing[0], `import {${existing[1].trimEnd()}, formatDuration } from '${from}'`)
  else text = text.replace(/^(import [^\n]*\n)/m, `import { formatDuration } from '${from}'\n$1`)
  console.log(`${apply ? 'edit' : 'would edit'} ${file}`)
  if (apply) writeFileSync(file, text)
}
