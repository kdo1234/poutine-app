// Golden-test kit for the one save: old and new run on the same record and drafts, and must write the same bytes.
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { serializeWorkspaceObject, serializeWorkspaceObjectForSave } from '../domain/objectYaml'
import type { ObjectKind, WorkspaceObject } from '../domain/types'
import { okObjectMutationReport } from './objectMutationReportFixtures'
import { failedReport } from './recordFixtures'
import { bindVaultDeletedLocally } from '../services/localObjectMergeHints'
import type { KindSaveContext } from '../app/orchestrators/kindSave'
import type { SaveManyRequest, SaveObjectRequest, ObjectMutationReport } from '../app/objectMutationCoordinator'

export const goldenNow = new Date('2026-11-01T12:00:00.000Z')
export const goldenVaultId = 'vault_golden'
export const flush = () => new Promise((resolve) => setImmediate(resolve))

const fileWith = (kind: ObjectKind, record: WorkspaceObject) => {
  const text = serializeWorkspaceObject(kind, record, { preserveUnknownFrom: null })
  const added = '# a comment that travels\nfutureKey = 1\n'
  return text.startsWith('+++\n') ? `+++\n${added}${text.slice(4)}` : `${added}${text}`
}

/** One written object, however it was asked for (a single save or a batch). */
type GoldenWrite = { kind: ObjectKind; object: WorkspaceObject; previous?: WorkspaceObject; errorPath?: string; unknownFromPath?: string; source?: string }
export type GoldenCapture = { result: unknown; writes: GoldenWrite[]; errors: unknown[]; other: unknown[] }
export const emptyCapture = (): GoldenCapture => ({ result: undefined, writes: [], errors: [], other: [] })

/** A context's write functions that capture. `fail`: the report (or a rejection) a write answers with. */
export function captureWrites(capture: GoldenCapture, fail?: () => ObjectMutationReport | Promise<ObjectMutationReport>) {
  const answer = async () => (fail ? fail() : okObjectMutationReport())
  return {
    saveObjectMutation: async (request: SaveObjectRequest) => {
      capture.writes.push(request as GoldenWrite)
      return answer()
    },
    saveManyObjectMutations: async (request: SaveManyRequest) => {
      for (const mutation of request.mutations) capture.writes.push({ ...(mutation as unknown as GoldenWrite), source: request.source })
      return answer()
    },
    showAppError: (...args: unknown[]) => capture.errors.push(args),
  }
}

/** A draft reader over one case's drafts. `alias`: old draft key to field key, while drafts still differ. */
export function goldenDraftField(drafts: Record<string, unknown>, alias: Record<string, string> = {}) {
  return ((_key: string, field: string, fallback: unknown) => {
    const name = alias[field] ?? field
    return name in drafts ? drafts[name] : fallback
  })
}

function bytesOf(kind: ObjectKind, object: WorkspaceObject, file: string | null) {
  const save = serializeWorkspaceObjectForSave(kind, object, { preserveUnknownFrom: file })
  return [save.text, save.keptText, save.droppedLines]
}

/** Same result, same request fields, same errors, same side calls, the same file bytes for a new file and a replaced one. */
/** For a field the new save leaves out when empty (`whenEmpty = "absent"`) where the old one kept the record's empty string: the bytes below still have to match. */
const withoutEmpty = (object: object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== '' && value !== undefined))

export function expectSameWrite(oldRun: GoldenCapture, newRun: GoldenCapture, options: { compareSource?: boolean; emptyIsAbsent?: boolean } = {}) {
  expect(newRun.result).toBe(oldRun.result)
  expect(newRun.errors).toEqual(oldRun.errors)
  expect(newRun.other).toEqual(oldRun.other)
  expect(newRun.writes.map((write) => write.object.id)).toEqual(oldRun.writes.map((write) => write.object.id))
  oldRun.writes.forEach((write, index) => {
    const next = newRun.writes[index] as GoldenWrite
    expect(next.kind).toBe(write.kind)
    expect(next.previous).toEqual(write.previous)
    expect(next.errorPath).toBe(write.errorPath)
    expect(next.unknownFromPath).toBe(write.unknownFromPath)
    if (options.compareSource !== false) expect(next.source).toBe(write.source)
    expect(options.emptyIsAbsent ? withoutEmpty(next.object) : next.object).toEqual(options.emptyIsAbsent ? withoutEmpty(write.object) : write.object)
    const replaced = fileWith(write.kind, write.previous ?? write.object)
    for (const file of [null, replaced]) expect(bytesOf(next.kind, next.object, file)).toEqual(bytesOf(write.kind, write.object, file))
  })
}

/** The context fields every golden case shares. */
export function goldenBaseContext(capture: GoldenCapture, drafts: Record<string, unknown>, alias: Record<string, string> = {}, fail?: Parameters<typeof captureWrites>[1]) {
  return { workspaceReady: true, sessionVaultId: goldenVaultId, draftField: goldenDraftField(drafts, alias), ...captureWrites(capture, fail) }
}
export type GoldenBase = ReturnType<typeof goldenBaseContext>

export function goldenSaveContext<K extends ObjectKind>(ctx: GoldenBase, records: KindSaveContext<K>['records']): KindSaveContext<K> {
  return { workspaceReady: ctx.workspaceReady, sessionVaultId: ctx.sessionVaultId, records, draftField: ctx.draftField, saveObjectMutation: ctx.saveObjectMutation, showAppError: ctx.showAppError }
}

/** The two ways a write fails: its report says so, or it rejects. */
export const goldenFailures: Array<[string, () => ObjectMutationReport | Promise<ObjectMutationReport>]> = [
  ['a failed report', () => failedReport('write failed', {}, { kind: 'task', objectId: 'x' })],
  ['a rejected write', () => Promise.reject(new Error('disk gone'))],
]

export function installGoldenClock() {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(goldenNow) })
  afterEach(() => { vi.useRealTimers(); bindVaultDeletedLocally(goldenVaultId, null) })
}
