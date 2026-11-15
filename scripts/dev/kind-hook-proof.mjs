#!/usr/bin/env node
// Plant proof for the kind hooks (CFG-B4): plants one change at a time, regenerates when TOML changed, runs real tsc, restores.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const edit = (file, from, to) => ({ file, from, to })
const APP = 'src/app/kindHooks'
const CASES = [
  { id: 'baseline', expect: 'pass', edits: [] },
  { id: 'remove declared hook: task cloneDraft', expect: 'fail', edits: [edit(`${APP}/task.app.ts`, /  cloneDraft: .*\n/, '')] },
  { id: 'remove declared hook: person mergeObjects', expect: 'fail', edits: [edit(`${APP}/person.app.ts`, /  mergeObjects: .*\n/, '')] },
  { id: 'add undeclared hook: person cloneDraft', expect: 'fail', edits: [edit(`${APP}/person.app.ts`, '} satisfies', '  cloneDraft: () => {},\n} satisfies')] },
  { id: 'add unknown hook name: person mergeObject', expect: 'fail', edits: [edit(`${APP}/person.app.ts`, '} satisfies', '  mergeObject: async () => {},\n} satisfies')] },
  { id: 'TOML adds clone to person: code now required', expect: 'fail', edits: [edit('kinds/person.kind.toml', 'contextMenu = ["open"', 'actionBar = ["clone"]\ncontextMenu = ["open"')] },
  { id: 'TOML removes merge from task: code now forbidden', expect: 'fail', edits: [edit('kinds/task.kind.toml', '"chat", "merge", "delete", "deleteSeries"]', '"chat", "delete", "deleteSeries"]')] },
  { id: 'TOML override on plain learnday, no [code] app: the generator refuses', expect: 'fail', edits: [edit('kinds/learnday.kind.toml', /$/, '\n[code]\nhooks = ["prepareSave"]\n')] },
  { id: 'TOML names a module that does not exist', expect: 'fail', edits: [edit('kinds/team.kind.toml', /$/, `\n[code]\napp = "${APP}/team.app.ts"\n`)] },
  { id: 'hook typed for the wrong record', expect: 'fail', edits: [edit(`${APP}/task.app.ts`, '  cloneDraft: (record, ctx) => makeTaskOrchestrators(ctx).taskDraftClone(record),', "  cloneDraft: (_record: import('../../domain/types').PersonRecord) => {},")] },
  { id: 'typetest teeth: exact Equal planted false', expect: 'fail', edits: [edit(`${APP}/tests/kindHooks.proof.ts`, "yes<Equal<Parameters<KindActions['task']['cloneDraft']>, [record: TaskRecord]>>()", "yes<Equal<Parameters<KindActions['task']['cloneDraft']>, [record: PersonRecord]>>()")] },
  { id: 'TOML add [calendar] to learnday: calendar hooks now required', expect: 'fail', edits: [edit('kinds/learnday.kind.toml', /$/, '\n[calendar]\ndateField = "date"\n')] },
  { id: 'remove task calendarEntry', expect: 'fail', edits: [edit(`${APP}/task.ui.tsx`, /  calendarEntry: \(row, ctx\) => \{[\s\S]*?\n  \},\n/, '')] },
]

const generate = () => execFileSync('npm', ['run', '--silent', 'config:generate'], { stdio: 'pipe' })
const tsc = () => {
  const r = spawnSync('npx', ['tsc', '-p', 'tsconfig.app.json', '--noEmit', '--incremental', 'false'], { encoding: 'utf8' })
  return r.stdout.split(/\r?\n/u).filter((l) => /error TS/.test(l))
}
let wrong = 0
for (const c of CASES) {
  const saved = new Map()
  let errors = []
  try {
    for (const e of c.edits) {
      const now = readFileSync(e.file, 'utf8')
      if (!saved.has(e.file)) saved.set(e.file, now)
      const after = now.replace(e.from, e.to)
      if (after === now) throw new Error(`${c.id}: edit did not apply`)
      writeFileSync(e.file, after)
    }
    try { generate(); errors = tsc() } catch (e) { errors = [`generator: ${String(e.stderr ?? e).split(/\r?\n/u).find((l) => l.startsWith('- ')) ?? 'refused'}`] }
  } finally {
    for (const [f, text] of saved) writeFileSync(f, text)
    generate()
  }
  const got = errors.length ? 'fail' : 'pass'
  const ok = c.expect === 'report' || c.expect === got
  if (!ok) wrong += 1
  const first = (errors[0] ?? '').replace(/^src\/app\/kindHooks\//u, '').slice(0, 170)
  console.log(`${ok ? 'OK ' : 'BAD'} ${c.id}: ${got} (${errors.length})${first ? ` | ${first}` : ''}`)
}
console.log(`${CASES.length} cases, ${wrong} wrong`)
process.exit(wrong ? 1 : 0)
