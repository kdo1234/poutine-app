import { describe, expect, it } from 'vitest'
import { createTestVault, seededNote, seededPerson, seededProject, seededTask } from '../test/testVaultFactory'
import type { WorkspaceObject } from '../domain/types'
import { queryGlobalSearchRowsFromDb } from './readModel/queries'
import { testReadModelDb } from '../test/readModelTestDb'

function elapsedMs(start: number) {
  return performance.now() - start
}

function expectUnderBudget(label: string, ms: number, budgetMs: number) {
  expect(ms, `${label} took ${Math.round(ms)}ms, budget ${budgetMs}ms`).toBeLessThan(budgetMs)
}

/** People/projects 5% each, tasks 60%, notes 30%, cross-linked like real vaults. */
function mixedVaultObjects(count: number) {
  const objects: Array<{ kind: 'person' | 'project' | 'task' | 'note'; object: WorkspaceObject }> = []
  const owners = Math.max(1, Math.round(count * 0.05))
  const ownerId = (index: number) => String(index % owners).padStart(8, '0')
  for (let index = 0; index < owners; index += 1) {
    objects.push({ kind: 'person', object: seededPerson({ id: `person_${ownerId(index)}`, firstName: `Person ${ownerId(index)}` }) })
    objects.push({ kind: 'project', object: seededProject({ id: `project_${ownerId(index)}`, name: `Project ${ownerId(index)}`, members: [`person_${ownerId(index)}`] }) })
  }
  for (let index = 0; index < Math.round(count * 0.6); index += 1) {
    const id = String(index).padStart(8, '0')
    objects.push({ kind: 'task', object: seededTask({ id: `task_${id}`, name: `Review item ${id}`, assignees: [`person_${ownerId(index)}`], projectId: `project_${ownerId(index)}` }) })
  }
  while (objects.length < count) {
    const id = String(objects.length).padStart(8, '0')
    objects.push({ kind: 'note', object: seededNote({ id: `note_${id}`, body: `Notes ${id} for [Project](poutine://project/project_${ownerId(objects.length)}).`, people: [`person_${ownerId(objects.length)}`], projectId: `project_${ownerId(objects.length)}` }) })
  }
  return objects
}

async function timedIndexBuild(count: number) {
  const vault = createTestVault({ objects: mixedVaultObjects(count) })
  vault.installElectronApi()
  const start = performance.now()
  const { index } = await vault.rebuildIndex()
  return { ms: elapsedMs(start), index }
}

describe('large vault performance gates', () => {
  // U5: every read-model row upsert validated the WHOLE table (dates, references, FTS), so a
  // first index build was quadratic: 1k objects 4.8 s, 4k 52 s, a 10k vault ~200 s to open.
  it('first index build scales linearly with vault size', async () => {
    const small = await timedIndexBuild(1_000)
    const large = await timedIndexBuild(4_000)
    // Linear is 4×; the quadratic build was ~11×.
    expect(large.ms / small.ms, `1k ${Math.round(small.ms)} ms, 4k ${Math.round(large.ms)} ms`).toBeLessThan(6)
  }, 300_000)

  it('indexes a 10k-object vault within the open-time budget', async () => {
    const { ms, index } = await timedIndexBuild(10_000)
    expect(queryGlobalSearchRowsFromDb(testReadModelDb(index), 'review item', { kinds: ['task'], limit: 5 })).toHaveLength(5)
    expectUnderBudget('10k-object index build', ms, 15_000)
  }, 300_000)

  it('indexes and searches thousands of mixed objects within a conservative budget', async () => {
    const objects: Array<{ kind: 'person' | 'project' | 'task' | 'note'; object: WorkspaceObject }> = []
    for (let index = 0; index < 200; index += 1) {
      const id = String(index + 1).padStart(8, '0')
      objects.push({ kind: 'person', object: seededPerson({ id: `person_${id}`, firstName: `Person ${id}` }) })
      objects.push({ kind: 'project', object: seededProject({ id: `project_${id}`, name: `Project ${id}`, members: [`person_${id}`] }) })
      objects.push({ kind: 'task', object: seededTask({ id: `task_${id}`, name: `Launch audit ${id}`, assignees: [`person_${id}`], projectId: `project_${id}` }) })
      objects.push({ kind: 'note', object: seededNote({ id: `note_${id}`, body: `Evidence log ${id} with markdown link [Project ${id}](poutine://project/project_${id}).`, people: [`person_${id}`], projectId: `project_${id}` }) })
    }
    const vault = createTestVault({ objects })
    vault.installElectronApi()

    const buildStart = performance.now()
    const { index } = await vault.rebuildIndex()
    const buildMs = elapsedMs(buildStart)
    const searchStart = performance.now()
    const matches = queryGlobalSearchRowsFromDb(testReadModelDb(index), 'launch audit', { kinds: ['task'], limit: 25 })
    const searchMs = elapsedMs(searchStart)

    expect(matches).toHaveLength(25)
    expect(matches[0]).toMatchObject({ kind: 'task' })
    expectUnderBudget('large vault index build', buildMs, 8_000)
    expectUnderBudget('large vault search', searchMs, 250)
  })
})
