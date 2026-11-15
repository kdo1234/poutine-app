// Renames the stored chat field `attachmentIds` to `sourceIds` in the listed files.
// Usage: node scripts/dev/codemods/chat-sourceids.mjs [--apply]
import { readFileSync, writeFileSync } from 'node:fs'
const files = ['docs/technical-guide.md','src/services/chatVault.ts','src/services/chatVault.test.ts','src/services/chatToolRun.ts','src/services/chatToolList.test.ts','src/services/sqliteIndex.ts','src/services/readModel/objectRefs.test.ts','src/test/deleteTestVault.ts','src/app/deleteGate.test.ts','src/app/deleteOperationRunner.test.ts','src/app/objectRemove.test.ts','src/app/objectDeleteOperation.test.ts','src/app/deleteFlow.test.ts']
const apply = process.argv.includes('--apply')
for (const f of files) {
  const s = readFileSync(f, 'utf8')
  const n = s.replace(/\battachmentIds\b/g, 'sourceIds')
  const count = (s.match(/\battachmentIds\b/g) ?? []).length
  console.log(`${f}: ${count}`)
  if (apply && n !== s) writeFileSync(f, n)
}
