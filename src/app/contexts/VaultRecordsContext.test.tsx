// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { objectKinds } from '../../domain/objectKindConfig'
import type { WorkspaceObject } from '../../domain/types'
import { recordFixture } from '../../test/recordFixtures'
import { VaultRecordsProvider } from './VaultRecordsContext'
import { useVaultRecordsCore } from './vaultRecordsContextObjects'
import type { VaultRecordsCoreApi } from './VaultRecordsContextTypes'

const records: WorkspaceObject[] = objectKinds.map((kind) => recordFixture(kind, { id: `${kind}_a` }))

function mount(extra?: (api: VaultRecordsCoreApi) => void) {
  const seen: VaultRecordsCoreApi[] = []
  let bump: () => void = () => {}
  function Probe() {
    const api = useVaultRecordsCore()
    seen.push(api)
    extra?.(api)
    return null
  }
  // The parent's own state: a change re-renders the provider without touching workspaceObjects.
  function Parent() {
    const [, setTick] = useState(0)
    bump = () => setTick((tick) => tick + 1)
    return <VaultRecordsProvider><Probe /></VaultRecordsProvider>
  }
  render(<Parent />)
  const latest = (): VaultRecordsCoreApi => {
    const api = seen.at(-1)
    if (!api) throw new Error('the probe has not rendered')
    return api
  }
  return { seen, latest, bump: () => act(() => bump()) }
}

describe('VaultRecordsProvider byId', () => {
  it('re-rendering with the same objects keeps byId and every entry identical', () => {
    const view = mount()
    act(() => view.latest().setWorkspaceObjects(records))
    const before = view.latest().byId
    view.bump()
    expect(view.latest().byId).toBe(before)
    for (const kind of objectKinds) expect(view.latest().byId[kind]).toBe(before[kind])
  })

  it('every kind has a Map, holding that kind\'s loaded records', () => {
    const view = mount()
    act(() => view.latest().setWorkspaceObjects(records))
    for (const kind of objectKinds) {
      const map = view.latest().byId[kind]
      expect(map).toBeInstanceOf(Map)
      expect([...map.keys()]).toEqual([`${kind}_a`])
    }
  })

  it('records.task and byId.task hold the same records', () => {
    const view = mount()
    act(() => view.latest().setWorkspaceObjects(records))
    expect(view.latest().records.task.map((task) => task.id)).toEqual([...view.latest().byId.task.keys()])
    expect(view.latest().records.task[0]).toBe(view.latest().byId.task.get('task_a'))
  })

  it('a change to workspaceObjects rebuilds byId, as it does today', () => {
    // No stabilizer: recordsByKind gives every kind a new array on any save, so every Map is new.
    const view = mount()
    act(() => view.latest().setWorkspaceObjects(records))
    const before = view.latest().byId
    act(() => view.latest().setWorkspaceObjects(records.map((record) => ({ ...record }))))
    expect(view.latest().byId).not.toBe(before)
    expect(view.latest().byId.task).not.toBe(before.task)
    expect([...view.latest().byId.task.keys()]).toEqual(['task_a'])
  })

  it('a probe effect on [byId.task] does not run again when an unrelated parent state changes', () => {
    let runs = 0
    const view = mount((api) => {
      useEffect(() => { runs += 1 }, [api.byId.task])
    })
    act(() => view.latest().setWorkspaceObjects(records))
    const afterLoad = runs
    view.bump()
    expect(runs).toBe(afterLoad)
  })
})
