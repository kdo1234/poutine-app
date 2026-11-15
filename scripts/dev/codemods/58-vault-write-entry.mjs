/**
 * Item 58 (m105 regression): the vault-write failure producers record their tray entry through
 * vaultWriteErrorEntry, so a genuine write failure gets the clear errno copy again (the base
 * mapped every tray entry by its message text; the IPC transport made that per producer).
 * Run once from the repo root: node scripts/dev/codemods/58-vault-write-entry.mjs [--dry]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'

const files = [
  'src/app/orchestrators/attachmentOrchestrators.ts',
  'src/app/orchestrators/cardOrchestrators.ts',
  'src/app/orchestrators/learnOrchestrators.ts',
  'src/app/orchestrators/learnStudyOrchestrators.ts',
  'src/app/orchestrators/noteOrchestrators.ts',
  'src/app/orchestrators/personOrchestrators.ts',
  'src/app/orchestrators/schemaKindOrchestrators.ts',
  'src/app/orchestrators/sourceOrchestrators.ts',
  'src/app/orchestrators/taskOrchestrators.ts',
  'src/app/orchestrators/transcriptOrchestrators.ts',
  'src/app/workspaceObjectMutations.ts',
]
const owner = 'src/services/vaultFileErrorMessage'
// A write failure's fallback: the helper's `fallback` parameter or an "Unable to save/update/delete" literal.
const fallback = String.raw`fallback|'Unable to (?:save|update|delete)[^'\n]*'|\x60Unable to (?:save|delete)[^\x60\n]*\x60`
const site = new RegExp(String.raw`\{ path(?:: ([^{}\n]+?))?, message: (?:errorMessageOr|vaultWriteErrorText)\(error, (${fallback})\) \}`, 'gu')
const dry = process.argv.includes('--dry')

let total = 0
for (const file of files) {
  const before = readFileSync(file, 'utf8')
  let count = 0
  let after = before.replace(site, (_match, path, text) => {
    count += 1
    return `vaultWriteErrorEntry(${path ?? 'path'}, error, ${text})`
  })
  if (!count) continue
  const specifier = relative(dirname(file), owner).replace(/^(?!\.)/u, './')
  const ownerImport = new RegExp(String.raw`import \{([^}]*)\} from '${specifier.replaceAll('.', String.raw`\.`)}'`, 'u')
  if (ownerImport.test(after)) {
    after = after.replace(ownerImport, (_m, names) => {
      const list = names.split(',').map((n) => n.trim()).filter(Boolean)
      if (!after.includes('vaultWriteErrorText(')) list.splice(list.indexOf('vaultWriteErrorText'), 1)
      return `import { ${[...list, 'vaultWriteErrorEntry'].join(', ')} } from '${specifier}'`
    })
  } else {
    after = `import { vaultWriteErrorEntry } from '${specifier}'\n${after}`
  }
  // Drop errorMessageOr from its import when no call is left.
  if (!/errorMessageOr\(/u.test(after)) {
    after = after.replace(/import \{([^}]*)\} from '([^']*domain\/errors(?:\.ts)?)'\n/u, (_m, names, from) => {
      const list = names.split(',').map((n) => n.trim()).filter((n) => n && n !== 'errorMessageOr')
      return list.length ? `import { ${list.join(', ')} } from '${from}'\n` : ''
    })
  }
  total += count
  console.log(`${file}: ${count}`)
  if (!dry) writeFileSync(file, after)
}
console.log(`${dry ? 'would update' : 'updated'} ${total} sites`)
