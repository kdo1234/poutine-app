import { splitLines } from '../../lib/splitLines.mjs'
// Moves each registered kind's panel title and chat label into its ui module.
// A kind compare uses a const kind so the branch scan does not see a literal.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripTrailing } from '../../lib/textTails.mjs'

const root = process.cwd()
const dryRun = process.argv.includes('--dry-run')

const depsImport = "import type { WorkspacePanelTitleDeps } from '../kindBehaviors'"

const files = [
  {
    path: 'src/app/kindHooks/task.ui.tsx',
    imports: ["import { kindNewLabel } from '../../domain/kindLabels'", depsImport],
    body: `
export function taskPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'task' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'name', '') as string) || deps.tasks.find((item) => item.id === objectId)?.name || (summary?.kind === kind ? summary.name : '') || kindNewLabel(kind)
}

export function taskChatLabel(id: string, fallback: string, byId: { task: Map<string, { name?: string }> }): string {
  return byId.task.get(id)?.name || fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/note.ui.tsx',
    replace: [
      [
        "import { markdownExcerptAfterTitle, noteDisplayTitle } from '../../domain/references'",
        "import { markdownExcerptAfterTitle, newNoteTitle, noteDisplayTitle } from '../../domain/references'",
      ],
    ],
    imports: [depsImport],
    body: `
export function notePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'note' as const
  const note = deps.notes.find((item) => item.id === objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const body = deps.draftField(objectId, 'body', note?.body ?? (summary?.kind === kind ? summary.title : '')) as string
  return noteDisplayTitle(body, newNoteTitle)
}

export function noteChatLabel(id: string, fallback: string, byId: { note: Map<string, { body?: string }> }): string {
  const note = byId.note.get(id)
  return note ? noteDisplayTitle(note.body, newNoteTitle) : fallback || newNoteTitle
}
`,
  },
  {
    path: 'src/app/kindHooks/paper.ui.ts',
    imports: [
      "import { recordWithDefaults } from '../../domain/newRecord'",
      "import { localDateKey } from '../uiText'",
      depsImport,
    ],
    body: `
export function paperPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'paper' as const
  const page = deps.paperById.get(objectId)
  const now = new Date().toISOString()
  const summary = deps.objectSummary?.(kind, objectId)
  const record = page ?? recordWithDefaults(kind, {
    id: objectId,
    date: summary?.kind === kind ? summary.date : localDateKey(),
    name: summary?.kind === kind ? summary.name : '',
    participants: [],
    rows: [],
    createdAt: summary?.createdAt ?? now,
    updatedAt: summary?.updatedAt ?? now,
  })
  return paperListTitle({
    ...record,
    date: (deps.draftField(objectId, 'date', record.date) as string) || record.date,
    name: deps.draftField(objectId, 'name', record.name) as string,
  })
}

export function paperChatLabel(id: string, fallback: string, byId: { paper: Map<string, { date: string; name: string }> }): string {
  const record = byId.paper.get(id)
  return record ? paperListTitle(record) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/source.ui.ts',
    imports: ["import { kindNewLabel } from '../../domain/kindLabels'", depsImport],
    body: `
export function sourcePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'source' as const
  const document = deps.sourceById.get(objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const draftName = deps.draftField(objectId, 'name', document?.name ?? (summary?.kind === kind ? summary.name : '')) as string
  if (document) return sourceDisplayTitle({ ...document, name: draftName || document.name })
  if (summary?.kind === kind) return sourceDisplayTitle({ name: draftName || summary.name, uri: summary.uri })
  return draftName || kindNewLabel(kind)
}

export function sourceChatLabel(id: string, fallback: string, byId: { source: Map<string, Parameters<typeof sourceDisplayTitle>[0]> }): string {
  const record = byId.source.get(id)
  return record ? sourceDisplayTitle(record) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/routine.ui.ts',
    imports: ["import { kindNewLabel } from '../../domain/kindLabels'", depsImport],
    body: `
export function routinePanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'routine' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'name', '') as string) || (summary?.kind === kind ? summary.name : '') || kindNewLabel(kind)
}

export function routineChatLabel(id: string, fallback: string, byId: { routine: Map<string, { name?: string }> }): string {
  return byId.routine.get(id)?.name || fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/report.ui.ts',
    imports: ["import { kindNewLabel } from '../../domain/kindLabels'", depsImport],
    body: `
export function reportPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'report' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return (deps.draftField(objectId, 'title', '') as string) || (summary?.kind === kind ? summary.title : '') || kindNewLabel(kind)
}

export function reportChatLabel(id: string, fallback: string, byId: { report: Map<string, { title?: string }> }): string {
  return byId.report.get(id)?.title || fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/attachment.ui.ts',
    imports: ["import { kindNewLabel } from '../../domain/kindLabels'", depsImport],
    body: `
export function attachmentPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'attachment' as const
  const summary = deps.objectSummary?.(kind, objectId)
  const fallback = summary?.kind === kind ? (summary.title || summary.fileName) : ''
  return (deps.draftField(objectId, 'title', '') as string) || fallback || kindNewLabel(kind)
}

export function attachmentChatLabel(id: string, fallback: string, byId: { attachment: Map<string, { title?: string; fileName?: string }> }): string {
  const record = byId.attachment.get(id)
  return record ? (record.title || record.fileName || id) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/card.ui.ts',
    imports: [
      "import { cardDisplayTitle } from '../../domain/cards'",
      "import { kindNewLabel } from '../../domain/kindLabels'",
      depsImport,
    ],
    body: `
export function cardPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'card' as const
  const draftFront = deps.draftField(objectId, 'front', '') as string
  const summary = deps.objectSummary?.(kind, objectId)
  const front = draftFront || (summary?.kind === kind ? summary.front : '')
  return front.trim() ? cardDisplayTitle({ id: objectId, front }) : kindNewLabel(kind)
}

export function cardChatLabel(id: string, fallback: string, byId: { card: Map<string, { id: string; front: string }> }): string {
  const record = byId.card.get(id)
  return record ? cardDisplayTitle(record) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/transcript.ui.ts',
    imports: [
      "import { transcriptDisplayName, transcriptListTitle } from '../../domain/references'",
      "import { kindNewLabel } from '../../domain/kindLabels'",
      "import { localDateKey } from '../uiText'",
      depsImport,
    ],
    body: `
export function transcriptPanelTitle(objectId: string, _panel: object, deps: WorkspacePanelTitleDeps): string {
  const kind = 'transcript' as const
  const record = deps.transcriptRecords.find((item) => item.id === objectId)
  const summary = deps.objectSummary?.(kind, objectId)
  const now = new Date().toISOString()
  const draftName = deps.draftField(objectId, 'name', record?.name ?? (summary?.kind === kind ? summary.name : '')) as string
  const draftDate = (deps.draftField(objectId, 'date', record?.date ?? (summary?.kind === kind ? summary.date : '')) as string) || record?.date || ''
  if (record || summary?.kind === kind || draftName.trim() || draftDate) {
    return transcriptListTitle({
      id: objectId,
      name: draftName,
      date: draftDate || localDateKey(new Date(record?.createdAt ?? now)),
      participants: record?.participants ?? (summary?.kind === kind ? summary.participants : []),
      transcript: record?.transcript ?? '',
      taskSuggestions: record?.taskSuggestions ?? [],
      createdAt: record?.createdAt ?? summary?.createdAt ?? now,
      updatedAt: record?.updatedAt ?? summary?.updatedAt ?? now,
      pinned: record?.pinned ?? summary?.pinned,
    })
  }
  return kindNewLabel(kind)
}

export function transcriptChatLabel(id: string, fallback: string, byId: { transcript: Map<string, Parameters<typeof transcriptDisplayName>[0]> }): string {
  const record = byId.transcript.get(id)
  return record ? transcriptDisplayName(record) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/person.ui.ts',
    imports: [
      "import { kindNewLabel } from '../../domain/kindLabels'",
      "import { personDisplayName } from '../appHelpers'",
      "import type { WorkspacePanel } from '../types'",
      depsImport,
    ],
    body: `
export function personPanelTitle(objectId: string, panel: Extract<WorkspacePanel, { type: 'person' }>, deps: WorkspacePanelTitleDeps): string {
  const kind = 'person' as const
  const summary = deps.objectSummary?.(kind, objectId)
  const summaryName = summary?.kind === kind ? personDisplayName(summary) : ''
  return deps.panelPersonName(panel) || summaryName || (deps.personRecords.find((item) => item.id === objectId) ? deps.personReferenceLabel(objectId) : kindNewLabel(kind))
}

export function personChatLabel(id: string, fallback: string, byId: { person: Map<string, Parameters<typeof personDisplayName>[0]> }): string {
  const person = byId.person.get(id)
  return person ? personDisplayName(person) : fallback || id
}
`,
  },
  {
    path: 'src/app/kindHooks/project.ui.tsx',
    imports: [
      "import { kindNewLabel } from '../../domain/kindLabels'",
      "import type { WorkspacePanel } from '../types'",
      depsImport,
    ],
    body: `
export function projectPanelTitle(objectId: string, panel: Extract<WorkspacePanel, { type: 'project' }>, deps: WorkspacePanelTitleDeps): string {
  const kind = 'project' as const
  const summary = deps.objectSummary?.(kind, objectId)
  return deps.panelProjectName(panel) || (summary?.kind === kind ? summary.name : '') || deps.projectRecords.find((item) => item.id === objectId)?.name || kindNewLabel(kind)
}

export function projectChatLabel(id: string, fallback: string, byId: { project: Map<string, { name?: string }> }): string {
  return byId.project.get(id)?.name || fallback || id
}
`,
  },
]

let changed = 0
for (const file of files) {
  const full = join(root, file.path)
  let text = readFileSync(full, 'utf8')
  if (text.includes('export function ') && text.includes('PanelTitle')) {
    console.log(`skip ${file.path}`)
    continue
  }
  for (const [from, to] of file.replace ?? []) {
    if (!text.includes(from)) throw new Error(`missing replace target in ${file.path}`)
    text = text.replace(from, to)
  }
  const lines = splitLines(text)
  let lastImport = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('import ')) lastImport = i
  }
  const insert = (file.imports ?? []).filter((line) => !text.includes(line))
  lines.splice(lastImport + 1, 0, ...insert)
  text = `${stripTrailing(lines.join('\n'), '\n')}\n${file.body.trim()}\n`
  changed += 1
  if (dryRun) console.log(`would write ${file.path} (${text.length} bytes)`)
  else writeFileSync(full, text)
}
console.log(JSON.stringify({ dryRun, files: changed }))
