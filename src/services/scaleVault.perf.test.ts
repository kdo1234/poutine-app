// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest'
import { createBlankObjectRecord } from '../domain/objectCreation'
import { objectKinds } from '../domain/objectKindConfig'
import { objectReferenceLinkLines, objectReferenceUrl } from '../domain/objectReferenceLinks'
import { testReadModelDb } from '../test/readModelTestDb'
import { deleteAndUndoScaleReports, gatherScaleSelectToo, scaleCounts, scaleObjects } from '../test/scaleVault'
import { createTestVault } from '../test/testVaultFactory'
import { parseVaultMessages } from './chatVault'
import type { VaultFileSource } from './deviceIndex/platform'
import { loadVaultIndexPaths } from './deviceIndex/vaultIndexFiles'
import { extractObjectReferenceIds, queryDeleteBlockingRefs } from './readModel/objectRefs'
import { queryGlobalSearchRowsFromDb, queryListRows, readModelListQueryKinds, upsertReadModelRows } from './readModel'

/** 3 times what one run alone measured (`POUTINE_SCALE_RECORD=1`), since up to six agents share the Mac. */
const budgetMs = {
  indexBuild: 73_000,
  listTasks: 100,
  listNotes: 100,
  search: 600,
  saveRow: 100,
  blockingRefs: 100,
  selectToo: 100,
  deleteAndUndo500: 4_300,
  chat5000: 600,
  links20000: 1_000,
}
const recording = process.env.POUTINE_SCALE_RECORD === '1'

function report(label: string, ms: number, budget: number) {
  if (recording) process.stdout.write(`scale ${label} ${Math.round(ms)}\n`)
  else expect(ms, `${label} took ${Math.round(ms)}ms, budget ${budget}ms`).toBeLessThan(budget)
}

function worstOf(times: number, run: () => void): number {
  let worst = 0
  for (let index = 0; index < times; index += 1) {
    const start = performance.now()
    run()
    worst = Math.max(worst, performance.now() - start)
  }
  return worst
}

// The test vault reaches its files through `window.poutine`; this node-environment file gives it a bare window.
Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
const vault = createTestVault({ objects: [...scaleObjects()] })
afterAll(() => vault.cleanup())
let built: ReturnType<typeof buildIndex> | undefined
async function buildIndex() {
  vault.installElectronApi()
  const start = performance.now()
  const { index } = await vault.rebuildIndex()
  return { index, db: testReadModelDb(index), ms: performance.now() - start }
}
const indexed = () => (built ??= buildIndex())

describe('a 50,000-object vault stays inside its budgets (READ-1, STORE-9)', () => {
  it('seeds 50,000 objects of all 14 kinds and builds the index', async () => {
    expect(Object.values(scaleCounts).reduce((sum, count) => sum + count, 0)).toBe(50_000)
    expect(Object.keys(scaleCounts).sort()).toEqual([...objectKinds].sort())
    const { db, ms } = await indexed()
    for (const kind of readModelListQueryKinds.filter((item) => item !== 'chat')) expect(queryListRows(db, { kind, page: { limit: 1, offset: 0 } }).totalCount, kind).toBeGreaterThan(0)
    report('indexBuild', ms, budgetMs.indexBuild)
  })

  it('lists one page of tasks with filters, and the newest notes', async () => {
    const { db } = await indexed()
    let tasks = 0
    report('listTasks', worstOf(20, () => {
      const result = queryListRows(db, { kind: 'task', filters: { assigneeId: 'person_00000007' }, page: { limit: 50, offset: 0 } })
      tasks = result.rows.length
    }), budgetMs.listTasks)
    expect(tasks).toBeGreaterThan(0)
    report('listNotes', worstOf(20, () => {
      expect(queryListRows(db, { kind: 'note', page: { limit: 50, offset: 0 } }).rows).toHaveLength(50)
    }), budgetMs.listNotes)
  })

  it('searches', async () => {
    const { db } = await indexed()
    report('search', worstOf(20, () => {
      expect(queryGlobalSearchRowsFromDb(db, 'review', { limit: 20 })).toHaveLength(20)
    }), budgetMs.search)
  })

  it('saves one object\'s index row', async () => {
    const { db } = await indexed()
    const note = createBlankObjectRecord('note', { id: 'note_00000042', taskId: 'task_00000042', body: `saved [a](${objectReferenceUrl('task_00000043')})` })
    report('saveRow', worstOf(200, () => upsertReadModelRows(db, 'note', note, 'note/note_00000042.md')), budgetMs.saveRow)
  })

  it('finds the links into 500 objects', async () => {
    const { db } = await indexed()
    const ids = Array.from({ length: 500 }, (_, index) => `task_${String(index).padStart(8, '0')}`)
    let found = 0
    report('blockingRefs', worstOf(1, () => { found = queryDeleteBlockingRefs(db, ids).length }), budgetMs.blockingRefs)
    expect(found).toBeGreaterThan(0)
  })

  it('gathers select-too to the 2,000 cap on a project with all its tasks', async () => {
    const { db } = await indexed()
    const start = performance.now()
    const gather = await gatherScaleSelectToo(db, { kind: 'project', id: 'project_00000000' })
    report('selectToo', performance.now() - start, budgetMs.selectToo)
    expect(gather.status).toBe('overCap')
  })

  it('deletes and undoes 500 reports in one job each', async () => {
    const { ms, ...outcome } = await deleteAndUndoScaleReports(500)
    report('deleteAndUndo500', ms, budgetMs.deleteAndUndo500)
    expect(outcome).toEqual({ jobs: 1, restored: 500, failed: [] })
  })

  it('parses, summarizes and indexes a 5,000-message chat', async () => {
    const { index } = await indexed()
    const text = 'x'.repeat(2_000)
    const raw = Array.from({ length: 5_000 }, (_, n) => JSON.stringify({
      id: `message_${n}`, role: n % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text: `${n} ${text}` }],
      createdAt: '2026-01-01T00:00:00.000Z', status: { type: 'complete', reason: 'stop' },
    })).join('\n')
    const chatId = 'chat_260101_000000_0a0a'
    const json = `${JSON.stringify({ format: 'poutine.chat.v1', id: chatId, title: 'Long chat', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', messageCount: 5_000, messages: [] }, null, 2)}\n`
    const files = new Map([[`chat/${chatId}.json`, json], [`chat/${chatId}.jsonl`, raw]])
    const source: VaultFileSource = {
      isDirectory: () => true,
      list: () => [...files.keys()].map((path) => `/vault/${path}`),
      read: (path) => {
        const text = files.get(path.slice('/vault/'.length))
        return text === undefined ? { missing: true } : { text }
      },
    }
    const start = performance.now()
    const loaded = loadVaultIndexPaths(source, '/vault', [{ path: `chat/${chatId}.json`, status: 'M' }])
    const messages = parseVaultMessages(raw)
    index.indexWorkspaceDelta({ root: '', objects: [], deletedPaths: [], chats: loaded.chats })
    report('chat5000', performance.now() - start, budgetMs.chat5000)
    expect(messages).toHaveLength(5_000)
    expect(json.length).toBeLessThan(8 * 1024)
    expect(loaded.errors).toEqual([])
  })

  it('extracts a report with 20,000 links', () => {
    const body = Array.from({ length: 20_000 }, (_, n) => `- [task ${n}](${objectReferenceUrl(`task_${String(n).padStart(8, '0')}`)}) some words after it`).join('\n')
    expect(body.length).toBeGreaterThan(1_000_000)
    const start = performance.now()
    expect(objectReferenceLinkLines(body)).toHaveLength(20_000)
    expect(extractObjectReferenceIds({ id: 'report_00000001', routineId: 'routine_00000001', body })).toHaveLength(20_001)
    report('links20000', performance.now() - start, budgetMs.links20000)
  })
})
