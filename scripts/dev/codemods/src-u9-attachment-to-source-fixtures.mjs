// SRC-U9 codemod: tests that used the removed `attachment` kind as a stand-in for "a file-owning
// record of a chat" use the `source` kind instead (same asset folder, same chatId link).
// Usage: node scripts/dev/codemods/src-u9-attachment-to-source-fixtures.mjs [--apply] <file>...
// Dry run prints the changed-line count per file.
import { readFileSync, writeFileSync } from 'node:fs'
import { splitLines } from '../../lib/splitLines.mjs'

const apply = process.argv.includes('--apply')
for (const file of process.argv.slice(2).filter((arg) => !arg.startsWith('--'))) {
  const before = readFileSync(file, 'utf8')
  const after = before
    .replace(/fileName: ('[^']*')/gu, 'originalFileName: $1')
    .replace(/\battachment_(\w+)/gu, 'source_$1')
    .replace(/'attachment'/gu, "'source'")
    .replace(/'attachment\/source_/gu, "'source/source_")
    .replace(/\ban attachment of a chat\b/gu, 'a source of a chat')
    .replace(/\ba chat attachment\b/gu, 'a chat source')
    .replace(/\bthat attachment\b/gu, 'that source')
    .replace(/'attachment "one"'/gu, "'source \"one\"'")
    .replace(/attachment "one"/gu, 'source "one"')
  const changed = splitLines(before).filter((line, i) => line !== splitLines(after)[i]).length
  console.log(`${file}: ${changed} lines${apply ? ' written' : ''}`)
  if (apply) writeFileSync(file, after)
}
