import { act, renderHook, waitFor } from '@testing-library/react'
import { useMemo, type ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { createServicePortTransport, type ServicePortLike } from '../../services/readModel/client/servicePortTransport'
import { viewListRows } from '../../services/readModel/client/typedReads'
import { ReadModelProvider } from './ReadModelContext'
import { useReadModelView } from './useReadModelView'
import { at } from '../../test/at';

// READ-6 / READ-7 on the desktop: the window's read model over its port into the device index
// service. A fake service answers what the window asks, as the service would.

type Read = { type: 'read'; id: number; op: string; args: unknown; scope: unknown; supersedes?: string }

function fakeService() {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const reads: Read[] = []
  const port: ServicePortLike = {
    postMessage(message) {
      if ((message as { type?: string }).type === 'read') reads.push(message as Read)
    },
    addEventListener(_type, listener) { listeners.add(listener) },
    removeEventListener(_type, listener) { listeners.delete(listener) },
    close() {},
  }
  const send = (message: Record<string, unknown>) => { for (const listener of [...listeners]) listener({ data: message }) }
  return { port, reads, send }
}

const projects = { kind: 'project' as const, filters: { archive: 'active' as const }, page: { limit: 500, offset: 0 } }

function useProjectIds() {
  const view = useReadModelView()
  return viewListRows(view, projects)?.rows.map((row) => row.id)
}

describe('the desktop read model (device index service transport)', () => {
  it('a render-time read the service could not answer yet (vault still building) is asked again when the vault becomes readable', async () => {
    const service = fakeService()
    const transport = createServicePortTransport()
    transport.attachPort(service.port)
    let vaultId = 'vault_path_derived'
    const wrapper = ({ children }: { children: ReactNode }) => <ReadModelProvider primaryVaultId={vaultId} transport={transport}>{children}</ReadModelProvider>
    const { result, rerender } = renderHook(() => useProjectIds(), { wrapper })
    await waitFor(() => expect(service.reads).toHaveLength(1))
    // The window stamps the vault with its durable id: it reads under that id from now on.
    vaultId = 'vault_stamped'
    rerender()
    await waitFor(() => expect(service.reads.some((read) => read.scope === 'vault_stamped')).toBe(true))
    const first = service.reads.find((read) => read.scope === 'vault_stamped') as Read
    act(() => service.send({ type: 'result', id: first.id, ok: false, error: { code: 'unavailable', message: 'not built yet' } }))
    expect(result.current).toBeUndefined()
    // The service built the stamped vault: it broadcasts `*` for it.
    act(() => service.send({ type: 'changed', vaultId: 'vault_stamped', indexVersion: 1, changed: [{ kind: '*' }], source: 'rebuild' }))
    await waitFor(() => expect(service.reads.filter((read) => read.scope === 'vault_stamped')).toHaveLength(2))
    const again = at(service.reads.filter((read) => read.scope === 'vault_stamped'), 1)
    act(() => service.send({ type: 'result', id: again.id, ok: true, value: { rows: [{ kind: 'project', id: 'project_demo_garden', title: 'Garden' }], totalCount: 1, page: projects.page } }))
    await waitFor(() => expect(result.current).toEqual(['project_demo_garden']))
  })

  it('keeps a memoized consumer\'s question while its owner re-renders before the answer arrives (an answer over a port takes several renders)', async () => {
    const service = fakeService()
    const transport = createServicePortTransport()
    transport.attachPort(service.port)
    const wrapper = ({ children }: { children: ReactNode }) => <ReadModelProvider primaryVaultId="vault_a" transport={transport}>{children}</ReadModelProvider>
    const { result, rerender } = renderHook(({ tick }) => {
      const view = useReadModelView()
      // Read once per view (memoized on it), as a settings panel does; `tick` re-renders the owner.
      const ids = useMemo(() => viewListRows(view, projects)?.rows.map((row) => row.id), [view])
      return { ids, tick }
    }, { wrapper, initialProps: { tick: 0 } })
    await waitFor(() => expect(service.reads).toHaveLength(1))
    rerender({ tick: 1 })
    rerender({ tick: 2 })
    rerender({ tick: 3 })
    // Still asked (not released and cancelled), and the answer reaches the consumer.
    expect(service.reads).toHaveLength(1)
    act(() => service.send({ type: 'result', id: at(service.reads, 0).id, ok: true, value: { rows: [{ kind: 'project', id: 'project_x', title: 'X' }], totalCount: 1, page: projects.page } }))
    await waitFor(() => expect(result.current.ids).toEqual(['project_x']))
  })
})
