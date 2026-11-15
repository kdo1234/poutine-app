import { kindMapFixture } from './kindMapFixture'
import { studyRecord } from './recordFixtures'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { objectReferenceUrl } from '../domain/objectReferenceLinks'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { gatherSelectToo, type DeleteTarget } from '../app/deleteGate'
import { runDeleteOperation, undoDeleteOperation } from '../app/objectDeleteOperation'
import { queryDeleteBlockingRefs } from '../services/readModel/objectRefs'
import type { TestReadModelDb } from './readModelTestDb'
import { deleteTestVault } from './deleteTestVault'

/** Deterministic objects for the scale test: every kind, about 3 counted links per object, plus body links. Every task with n % 10 = 5 belongs to project 0: 2,350 tasks, past the select-too cap. */
export type ScaleCounts = Readonly<Record<ObjectKind, number>>

export const scaleCounts: ScaleCounts = kindMapFixture<ScaleCounts>(() => 0, {
  person: 1500, project: 1000, task: 23500, note: 14000, transcript: 1500, paper: 1000, source: 1500, routine: 50,
  report: 2000, card: 3000, study: 500, team: 50, learnday: 365, learnpack: 35,
})

const idOf = (kind: ObjectKind, n: number) => `${kind}_${String(n).padStart(8, '0')}`
const pick = (kind: ObjectKind, n: number) => idOf(kind, n % scaleCounts[kind])
const dayAfter2020 = (n: number) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10)

function scaleObject(kind: ObjectKind, n: number): WorkspaceObject {
  const id = idOf(kind, n)
  switch (kind) {
    case 'person': return createBlankObjectRecord('person', { id, firstName: `Person ${n}` })
    case 'project': return createBlankObjectRecord('project', { id, name: `project ${n}`, members: [pick('person', n)] })
    case 'task': return createBlankObjectRecord('task', {
      id, name: `Review item ${n}`, projectId: n % 10 === 5 ? idOf('project', 0) : pick('project', n), assignees: [pick('person', n)],
      ...(n % 10 === 0 && n > 0 ? { parentTaskId: idOf('task', n - 1) } : {}),
    })
    case 'note': return createBlankObjectRecord('note', {
      id, taskId: pick('task', n), projectId: pick('project', n),
      body: `Note ${n} about review. [a](${objectReferenceUrl(pick('task', n + 1))}) and [b](${objectReferenceUrl(pick('project', n))}).`,
    })
    case 'transcript': return createBlankObjectRecord('transcript', { id })
    case 'paper': return createBlankObjectRecord('paper', { id })
    case 'source': return createBlankObjectRecord('source', { id })
    case 'routine': return createBlankObjectRecord('routine', { id, name: `routine ${n}` })
    case 'report': return createBlankObjectRecord('report', { id, routineId: pick('routine', n), title: `Report ${n}` })
    case 'card': return createBlankObjectRecord('card', { id, front: `Front ${n}`, sourceId: pick('source', n) })
    case 'study': return studyRecord({ id })
    case 'team': return createBlankObjectRecord('team', { id, name: `team ${n}` })
    case 'learnday': return createBlankObjectRecord('learnday', { id, date: dayAfter2020(n) })
    case 'learnpack': return createBlankObjectRecord('learnpack', { id, packId: `pack-${n}` })
    default: return createBlankObjectRecord(kind as ObjectKind, { id })
  }
}

/** Every object of the scale vault, kind by kind: `n` alone decides every field. */
export function* scaleObjects(): Generator<{ kind: ObjectKind; object: WorkspaceObject }> {
  for (const kind of Object.keys(scaleCounts) as ObjectKind[]) {
    for (let n = 0; n < scaleCounts[kind]; n += 1) yield { kind, object: scaleObject(kind, n) }
  }
}

/** select-too from `start` over the index's counted links, with a fast fake for reading the linking files. */
export function gatherScaleSelectToo(db: TestReadModelDb, start: DeleteTarget) {
  return gatherSelectToo({
    settleWrites: async () => undefined,
    indexCaughtUp: async () => true,
    blockingRefs: async (ids) => queryDeleteBlockingRefs(db, ids),
    readLinker: async () => ({ status: 'present', title: 'linker', archived: false }),
    otherHolders: async () => [],
  }, [start])
}

/** Deletes `count` reports of one routine in one job, then undoes it: the jobs run, what the undo brought back and the time of both. */
export async function deleteAndUndoScaleReports(count: number) {
  const vault = await deleteTestVault()
  try {
    await vault.put('routine', createBlankObjectRecord('routine', { id: 'routine_daily', name: 'Daily' }))
    const reports = Array.from({ length: count }, (_, index) => createBlankObjectRecord('report', { id: `report_r${index}`, title: `report_r${index}`, routineId: 'routine_daily' }))
    await vault.put('report', ...reports)
    vault.state.jobs = 0
    const start = performance.now()
    const result = await runDeleteOperation(vault.operationPorts, { title: `${count} reports`, members: reports.map((item) => vault.member('report', item.id)) })
    if (!result.ok) throw new Error(result.error)
    const jobs = vault.state.jobs
    const undone = await undoDeleteOperation(vault.operationPorts, result.entry)
    return { jobs, restored: undone.restored, failed: undone.failed, ms: performance.now() - start }
  } finally {
    await vault.cleanup()
  }
}
