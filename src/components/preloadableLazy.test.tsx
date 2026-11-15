import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Suspense, useEffect, useState, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { lazyModule } from '../domain/lazyModule'
import { deferred } from '../test/recordFixtures'
import { WorkspaceErrorBoundary } from './WorkspaceErrorBoundary'
import { preloadableLazy } from './preloadableLazy'

vi.mock(import('../services/runtimeDiagnostics'), async (importOriginal) => ({
  ...(await importOriginal()),
  recordRuntimeDiagnostic: vi.fn(),
}))



describe('preloadableLazy', () => {
  it('suspends until the chunk loads, then renders the component', async () => {
    const chunk = deferred<(props: { label: string }) => ReactElement>()
    const Panel = preloadableLazy('Panel', () => chunk.promise)
    render(<Suspense fallback={<span>Loading panel</span>}><Panel label="Settings" /></Suspense>)
    expect(screen.getByText('Loading panel')).toBeInTheDocument()
    await act(async () => { chunk.resolve(({ label }) => <h1>{label}</h1>) })
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  })

  it('mounts synchronously once preloaded, loading the chunk only once', async () => {
    const load = vi.fn(async () => ({ label }: { label: string }) => <h1>{label}</h1>)
    const Panel = preloadableLazy('Panel', load)
    await Promise.all([Panel.preload(), Panel.preload()])
    render(<Suspense fallback={<span>Loading panel</span>}><Panel label="Tasks" /></Suspense>)
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument()
    expect(screen.queryByText('Loading panel')).not.toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
    expect(Panel.name).toBe('Panel')
  })

  it('never remounts an instance that mounted while its chunk was loading', async () => {
    const chunk = deferred<(props: { label: string }) => ReactElement>()
    const mounts = vi.fn()
    function Stateful({ label }: { label: string }) {
      const [count, setCount] = useState(0)
      useEffect(() => { mounts() }, [])
      return <button type="button" onClick={() => setCount(count + 1)}>{label} {count}</button>
    }
    const Panel = preloadableLazy('Panel', () => chunk.promise)
    const view = render(<Suspense fallback={<span>Loading panel</span>}><Panel label="Note" /></Suspense>)
    await act(async () => { chunk.resolve(Stateful) })
    const button = await screen.findByRole('button', { name: 'Note 0' })
    act(() => { button.click() })
    view.rerender(<Suspense fallback={<span>Loading panel</span>}><Panel label="Note" /></Suspense>)
    expect(screen.getByRole('button', { name: 'Note 1' })).toBeInTheDocument()
    expect(mounts).toHaveBeenCalledTimes(1)
  })

  it('retries a failed chunk load on the next preload', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(() => <h1>Loaded</h1>)
    const Panel = preloadableLazy('Panel', load)
    await expect(Panel.preload()).rejects.toThrow('offline')
    await expect(Panel.preload()).resolves.toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('a failed chunk load shows the panel notice and Retry loads the chunk', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const load = vi.fn()
        .mockRejectedValueOnce(new Error('chunk failed'))
        .mockResolvedValueOnce(() => <h1>Loaded</h1>)
      const Panel = preloadableLazy('Panel', load)
      render(
        <WorkspaceErrorBoundary variant="panel" region="note:1">
          <Suspense fallback={<span>Loading panel</span>}>
            <Panel />
          </Suspense>
        </WorkspaceErrorBoundary>,
      )
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Poutine saved the details in its diagnostics log.')
      expect(screen.getByRole('alert')).not.toHaveTextContent('chunk failed')
      expect(load).toHaveBeenCalledTimes(1)
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('heading', { name: 'Loaded' })).toBeInTheDocument()
      expect(load).toHaveBeenCalledTimes(2)
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('lazyModule', () => {
  it('shares one in-flight load and clears the memo when it rejects', async () => {
    let resolveLoad: (value: number) => void = () => undefined
    const load = vi.fn(() => new Promise<number>((resolve) => { resolveLoad = resolve }))
    const loadOnce = lazyModule(load)
    const first = loadOnce()
    const second = loadOnce()
    resolveLoad(2)
    await expect(first).resolves.toBe(2)
    await expect(second).resolves.toBe(2)
    expect(load).toHaveBeenCalledTimes(1)

    load.mockReset()
    load.mockRejectedValueOnce(new Error('offline'))
    load.mockResolvedValueOnce(3)
    const failed = lazyModule(load)
    await expect(failed()).rejects.toThrow('offline')
    await expect(failed()).resolves.toBe(3)
    expect(load).toHaveBeenCalledTimes(2)
  })
})
