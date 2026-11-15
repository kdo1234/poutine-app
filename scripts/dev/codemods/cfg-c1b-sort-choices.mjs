// CFG C1b-2: give each sortable kind `sortChoices` in [list] plus `sort` and `direction` list filters.
// Text append only. Usage: node scripts/dev/codemods/cfg-c1b-sort-choices.mjs [--dry]
import { readFileSync, writeFileSync } from 'node:fs'
import { stripTrailing } from '../../lib/textTails.mjs'

const dry = process.argv.includes('--dry')
const choices = {
  source: [['updated', 'Updated'], ['name', 'Name']],
  routine: [['updated', 'Updated'], ['name', 'Name']],
  report: [['updated', 'Updated'], ['title', 'Title'], ['generated', 'Generated']],
  attachment: [['updated', 'Updated'], ['title', 'Title'], ['file', 'File name']],
  team: [['updated', 'Updated'], ['name', 'Name']],
  card: [['updated', 'Updated'], ['due', 'Due'], ['front', 'Front']],
  study: [['updated', 'Updated'], ['upNextAt', 'Up next'], ['listenedAt', 'Listened']],
}
for (const [kind, list] of Object.entries(choices)) {
  const file = `kinds/${kind}.kind.toml`
  let text = readFileSync(file, 'utf8')
  if (text.includes('sortChoices')) throw new Error(`${file} already has sortChoices`)
  const lines = list.map(([value, label]) => `  { value = "${value}", label = "${label}" },`).join('\n')
  const anchor = /^\[list\]\ntitleField = "[^"]+"\n/m
  if (!anchor.test(text)) throw new Error(`${file}: no [list] titleField anchor`)
  text = text.replace(anchor, (m) => `${m}sortChoices = [\n${lines}\n]\n`)
  const options = `[${list.map(([v]) => `"${v}"`).join(', ')}]`
  text = stripTrailing(text, '\n') + '\n' +
    `\n[[list.filters]]\nkey = "sort"\ntype = "enum"\noptions = ${options}\ndefault = "updated"\n` +
    `\n[[list.filters]]\nkey = "direction"\ntype = "enum"\noptions = ["asc", "desc"]\ndefault = "desc"\n`
  console.log(`${dry ? 'would edit' : 'edit'} ${file}`)
  if (!dry) writeFileSync(file, text)
}
