// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import type { DefaultHookContext } from './kindHooks'
import { createBlankObjectRecord } from '../../domain/objectCreation'
import type { TeamRecord } from '../../domain/types'
import { defaultAppHooks } from './kindDefaults'
import type { ShellHookContext } from './kindHooks'

function shell(patchDrafts = vi.fn(), openObjectKindPanel = vi.fn()) {
  const context = {
    workspaceReady: true,
    sessionVaultId: 'v',
    records: Object.fromEntries(objectKinds.map((kind) => [kind, []])),
    draftField: (_key: string, _field: string, fallback: unknown) => fallback,
    patchDrafts,
    saveObjectMutation: vi.fn(),
    showAppError: vi.fn(),
    openObjectKindPanel,
  } as unknown as DefaultHookContext
  return { context, patchDrafts, openObjectKindPanel }
}

describe('default app hooks', () => {
  it("a plain kind's createObject makes a blank and opens its panel", () => {
    const { context, openObjectKindPanel } = shell()
    const createObject = defaultAppHooks('team').createObject as (options: undefined, shell: DefaultHookContext) => void
    createObject(undefined, context)
    expect(openObjectKindPanel).toHaveBeenCalledWith('team', expect.any(String), undefined)
  })

  it('does nothing while the workspace is not ready', () => {
    const { context, openObjectKindPanel } = shell()
    const createObject = defaultAppHooks('study').createObject as (options: undefined, shell: DefaultHookContext) => void
    createObject(undefined, { ...context, workspaceReady: false })
    expect(openObjectKindPanel).not.toHaveBeenCalled()
    createObject(undefined, context)
    expect(openObjectKindPanel).toHaveBeenCalledWith('study', expect.any(String), undefined)
  })
})

const eng = createBlankObjectRecord('team', { id: 'team_eng', name: 'Engineering', subteams: ['team_web'] }) as TeamRecord
const web = createBlankObjectRecord('team', { id: 'team_web', name: 'Web' }) as TeamRecord

function teamSaves(
  drafts: Record<string, Record<string, unknown>>,
  teamGraphEdges?: readonly { readonly teamId: string; readonly subteamId: string }[] | null,
) {
  const saveObjectMutation = vi.fn(async () => ({ saved: [], failed: [] }) as never)
  const base = shell().context
  const context = {
    ...base,
    records: { ...base.records, team: [eng, web] },
    teamRecords: [eng, web],
    draftField: (key: string, field: string, fallback: unknown) => (drafts[key] && field in drafts[key] ? drafts[key][field] : fallback),
    saveObjectMutation,
    teamGraphEdges,
  } as unknown as ShellHookContext
  const teamSave = defaultAppHooks('team').save as (record: TeamRecord, shell: ShellHookContext) => unknown
  return { api: { teamDraftSave: (record: TeamRecord) => teamSave(record, context) }, saveObjectMutation }
}

describe('the default save', () => {
  it('every kind has one', () => {
    for (const kind of objectKinds) expect(typeof defaultAppHooks(kind).save).toBe('function')
  })

  it("a plain kind's save answers what runKindSave answers", () => {
    const { api, saveObjectMutation } = teamSaves({})
    expect(api.teamDraftSave(web)).toBe(true)
    expect(saveObjectMutation).toHaveBeenCalledTimes(1)
  })

  it('team orchestrators save drafted members, leads and sub-teams', () => {
    const { api, saveObjectMutation } = teamSaves({ team_web: { members: ['person_bo'], leads: ['person_bo'], subteams: [] } })
    expect(api.teamDraftSave(web)).toBe(true)
    const request = (saveObjectMutation.mock.calls[0] as unknown as [{ object: TeamRecord }])[0]
    expect(request.object).toMatchObject({ id: 'team_web', members: ['person_bo'], leads: ['person_bo'] })
    expect(request.object).not.toHaveProperty('subteams')
  })

  it('team orchestrators refuse to save a sub-team edit that makes a team contain itself', () => {
    const { api, saveObjectMutation } = teamSaves({ team_web: { subteams: ['team_eng'] } })
    expect(api.teamDraftSave(web)).toBe(false)
    expect(saveObjectMutation).not.toHaveBeenCalled()
  })

  it('team orchestrators refuse a cycle that only the read-model edges show, and wait while that graph has not arrived', () => {
    const storage = createBlankObjectRecord('team', { id: 'team_storage', name: 'Storage', subteams: [] }) as TeamRecord
    const edges = [{ teamId: 'team_platform', subteamId: 'team_infra' }, { teamId: 'team_infra', subteamId: 'team_storage' }]
    const shown = teamSaves({ team_storage: { subteams: ['team_platform'] } }, edges)
    expect(shown.api.teamDraftSave(storage)).toBe(false)
    expect(shown.saveObjectMutation).not.toHaveBeenCalled()
    const waiting = teamSaves({ team_storage: { subteams: ['team_platform'] } }, null)
    expect(waiting.api.teamDraftSave(storage)).toBe(false)
    expect(waiting.saveObjectMutation).not.toHaveBeenCalled()
  })
})
