// C5-1 step 6-8, run once: removes the hand-written record, summary, row and filter declarations that
// kindTypes.generated.ts and kindReadModelTypes.generated.ts now hold, each with its attached leading comment.
// usage: node scripts/dev/codemods/cfg-c5-swap-types.mjs <repoRoot> [--dry]. Prints the removed names per file.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
const root = path.resolve(process.argv[2]); const dry = process.argv.includes('--dry')
const ts = createRequire(path.join(root, 'package.json'))('typescript')
const P = (s) => s[0].toUpperCase() + s.slice(1)
const kinds = fs.readdirSync(path.join(root, 'kinds')).filter((f) => f.endsWith('.kind.toml')).map((f) => P(f.replace('.kind.toml', '')))
const plan = {
  'src/domain/types.ts': ['ObjectKind', 'TaskStatus', 'PaperLayout', 'ReportTrigger', 'ReportStatus', 'ObjectKindRecordMap', 'WorkspaceObject', 'AnyObjectSummary', ...kinds.flatMap((k) => [`${k}Record`, `${k}Summary`])],
  'src/services/readModel/types.ts': [...kinds.flatMap((k) => [`${k}ListFilters`, `${k}ListRow`]), 'StudyListFilterExtension', 'ReadModelListRowsByKind', 'ReadModelListFiltersByKind', 'ReadModelListSortFieldsByKind'],
  'src/domain/objectListConfig.ts': [...['Transcript', 'Paper', 'People', 'Project', 'Note', 'Source', 'Routine', 'Report', 'Attachment', 'Card', 'Study', 'Team', 'Learnday', 'Learnpack'].map((k) => `${k}ListFilters`), 'ObjectListFiltersByKind'],
  'src/domain/taskListFilters.ts': ['TaskListFilters'],
}
for (const [rel, names] of Object.entries(plan)) {
  const file = path.join(root, rel); const text = fs.readFileSync(file, 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const want = new Set(names); const cuts = []; const seen = []
  for (const n of sf.statements) {
    if (!(ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) || !want.has(n.name.text)) continue
    let start = n.getStart(sf, false)
    const comments = ts.getLeadingCommentRanges(text, n.getFullStart()) ?? []
    for (let i = comments.length - 1; i >= 0; i--) {
      if (/\n[ \t]*\n/u.test(text.slice(comments[i].end, start))) break
      start = comments[i].pos
    }
    let end = n.end
    const tail = /^[ \t]*\/\/[^\n]*/u.exec(text.slice(end)) // a trailing line comment goes with the declaration
    if (tail) end += tail[0].length
    if (text[end] === '\n') end += 1
    cuts.push([start, end]); seen.push(n.name.text)
  }
  let out = text
  for (const [s, e] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + out.slice(e)
  out = out.replace(/\n{3,}/gu, '\n\n')
  console.log(JSON.stringify({ file: rel, removed: seen.length, missing: names.filter((x) => !seen.includes(x)) }))
  if (!dry) fs.writeFileSync(file, out)
}
