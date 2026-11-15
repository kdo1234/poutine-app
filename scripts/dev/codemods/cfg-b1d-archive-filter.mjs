// CFG-B1d (decision 18): `archive` is the one archive filter. Removes `"archived"` from each
// `[poutineView] filters` list and `archived = "boolean"` from each `filterValues` in kinds/*.kind.toml.
// Usage: node scripts/dev/codemods/cfg-b1d-archive-filter.mjs [--dry]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dry = process.argv.includes('--dry')
const dir = 'kinds'
const edits = [
  [/(filters = \[[^\]]*?)"archived", /gu, '$1'],
  [/(filters = \[[^\]]*?), "archived"(?=\])/gu, '$1'],
  [/archived = "boolean", /gu, ''],
  [/, archived = "boolean"(?= \})/gu, ''],
]
for (const name of readdirSync(dir).filter((file) => file.endsWith('.kind.toml'))) {
  const path = join(dir, name)
  const before = readFileSync(path, 'utf8')
  let after = before
  for (const [pattern, replacement] of edits) after = after.replace(pattern, replacement)
  if (after === before) continue
  console.log(`${dry ? 'would edit' : 'edited'} ${path}`)
  if (!dry) writeFileSync(path, after)
}
