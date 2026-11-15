import { describe, expect, it } from 'vitest'
import { objectArchiveMutation } from './archiveMutation'
import type { WorkspaceObject } from './types'

const withStatus = (status: string, archived: boolean) => ({ id: 'task_1', status, archived }) as unknown as WorkspaceObject

describe('objectArchiveMutation', () => {
  it('unarchiving a skipped task makes it open', () => {
    expect(objectArchiveMutation('task', withStatus('skipped', true), false)).toMatchObject({ status: 'open', archived: false })
  })
  it('archiving leaves status', () => {
    expect(objectArchiveMutation('task', withStatus('skipped', false), true)).toMatchObject({ status: 'skipped', archived: true })
  })
  it("a report's skipped status stays when unarchived", () => {
    expect(objectArchiveMutation('report', withStatus('skipped', true), false)).toMatchObject({ status: 'skipped', archived: false })
  })
  it('an open task stays open', () => {
    expect(objectArchiveMutation('task', withStatus('open', true), false)).toMatchObject({ status: 'open', archived: false })
  })
})
