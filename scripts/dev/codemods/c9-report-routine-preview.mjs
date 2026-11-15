#!/usr/bin/env node
// C9-2 (D12): a report names its routine, not a schedule. Renames the report row's preview key `schedule` to
// `routine` and the three helper names. `--dry-run` prints each file and count without writing.
import fs from 'node:fs'
const dry = process.argv.includes('--dry-run')
const edits = {
  'src/app/listPanelBodies.tsx': [
    [/row\.schedule\b/gu, 'row.routine'],
    [/reportScheduleMetaLabel/gu, 'reportRoutineMetaLabel'],
    [/'Schedule'/gu, "'Routine'"],
    [/\bscheduleLabel\b/gu, 'routineLabel'],
  ],
  'src/domain/routineDelete.ts': [[/reportScheduleMetaLabel/gu, 'reportRoutineMetaLabel'], [/routineRunScheduleLabel/gu, 'routineRunRoutineLabel']],
  'src/domain/routineDelete.test.ts': [[/reportScheduleMetaLabel/gu, 'reportRoutineMetaLabel'], [/routineRunScheduleLabel/gu, 'routineRunRoutineLabel']],
  'src/app/reportPanelModel.ts': [[/routineRunScheduleLabel/gu, 'routineRunRoutineLabel'], [/reportScheduleLabel/gu, 'reportRoutineLabel']],
  'src/components/ReportObjectPanel.tsx': [[/reportScheduleLabel/gu, 'reportRoutineLabel']],
  'kinds/report.kind.toml': [[/key = "schedule"/gu, 'key = "routine"'], [/label = "Schedule"/gu, 'label = "Routine"']],
}
for (const [file, rules] of Object.entries(edits)) {
  if (!fs.existsSync(file)) continue
  let text = fs.readFileSync(file, 'utf8'); let n = 0
  for (const [re, to] of rules) text = text.replace(re, () => { n += 1; return to })
  console.log(`${file}: ${n}`)
  if (!dry && n) fs.writeFileSync(file, text)
}
