import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MemoryStorage } from '../domain/__fixtures__/memoryStorage'
import { NotebookView } from './NotebookView'
import { KernelClient, type WorkerLike } from '../kernel/kernelClient'
import type { KernelRequest, KernelResponse } from '../kernel/kernelProtocol'

class FakeWorker implements WorkerLike {
  posted: KernelRequest[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  postMessage(message: unknown): void {
    this.posted.push(message as KernelRequest)
  }

  terminate(): void {}

  emit(data: KernelResponse): void {
    this.onmessage?.({ data } as MessageEvent)
  }
}

/** A KernelClient wired to a FakeWorker that answers `exec` by echoing back
 * a fixed stdout line + result repr, so NotebookView tests exercise the real
 * exec/display plumbing without a real Pyodide worker. */
function makeTestKernel() {
  let worker: FakeWorker | null = null
  const client = new KernelClient({
    createWorker: () => {
      worker = new FakeWorker()
      return worker
    },
    baseUrl: '/base/',
  })
  return {
    client,
    async respondToNextExec(repr: string) {
      // Waits for the worker to exist and have received `init` (posted
      // synchronously by ensureStarted()), then answers `ready` — which
      // synchronously flushes the queued `exec` — and answers it too.
      await waitFor(() => {
        if (!worker?.posted.some((m) => m.type === 'init')) throw new Error('worker not started yet')
      })
      const w = worker as FakeWorker
      w.emit({ type: 'ready', pyodide: '0.0.0', numpy: '0.0.0', ms: 1 })
      const execMsg = w.posted.find((m) => m.type === 'exec') as { id: string } | undefined
      if (!execMsg) throw new Error('exec was not queued before ready')
      w.emit({ type: 'stream', id: execMsg.id, name: 'stdout', text: '1\n' })
      w.emit({ type: 'result', id: execMsg.id, repr })
      w.emit({ type: 'done', id: execMsg.id, ms: 2 })
    },
  }
}

describe('NotebookView', () => {
  it('renders reference cells, a section label, then user cells', async () => {
    const { client } = makeTestKernel()
    render(
      <NotebookView
        ns="softmax"
        referenceCells={['import torch']}
        userCells={['x = 1']}
        onUserCellsChange={() => {}}
        kernel={client}
      />,
    )
    // The cell editor loads lazily (CodeMirror is Run-tab-only weight — see
    // NotebookCell.tsx's comment on why).
    expect(await screen.findByLabelText('Reference cell 1 code editor')).toBeInTheDocument()
    expect(screen.getByText('Your notebook')).toBeInTheDocument()
    expect(await screen.findByLabelText('Notebook cell 1 code editor')).toBeInTheDocument()
  })

  it('seeds the concept\'s own "Try it" snippet when the learner has no cells yet', async () => {
    const { client } = makeTestKernel()
    render(
      <NotebookView
        ns="softmax"
        referenceCells={['x = 1']}
        userCells={[]}
        seedCell={'z = torch.tensor([2.0, 1.0])\nlab.show(torch.softmax(z, dim=-1))'}
        onUserCellsChange={() => {}}
        kernel={client}
      />,
    )
    expect(screen.getByText('Your notebook')).toBeInTheDocument()
    const editor = await screen.findByLabelText('Notebook cell 1 code editor')
    expect(editor).toHaveTextContent('torch.softmax')
  })

  it('labels reference cells as read-only study code', () => {
    const { client } = makeTestKernel()
    render(
      <NotebookView ns="softmax" referenceCells={['x = 1']} userCells={[]} onUserCellsChange={() => {}} kernel={client} />,
    )
    expect(screen.getByText('From the reference implementation (read-only)')).toBeInTheDocument()
  })

  it('Add cell appends an empty user cell and reports it via onUserCellsChange', async () => {
    const { client } = makeTestKernel()
    const changes: string[][] = []
    render(
      <NotebookView
        ns="softmax"
        referenceCells={[]}
        userCells={['x = 1']}
        onUserCellsChange={(cells) => changes.push(cells)}
        kernel={client}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /add cell/i }))
    expect(changes.at(-1)).toEqual(['x = 1', ''])
    expect(await screen.findByLabelText('Notebook cell 2 code editor')).toBeInTheDocument()
  })

  it('editing a user cell reports the updated code via onUserCellsChange', async () => {
    const { client } = makeTestKernel()
    const changes: string[][] = []
    render(
      <NotebookView
        ns="softmax"
        referenceCells={[]}
        userCells={['x = 1']}
        onUserCellsChange={(cells) => changes.push(cells)}
        kernel={client}
      />,
    )
    fireEvent.change(await screen.findByLabelText('Notebook cell 1'), { target: { value: 'x = 2' } })
    expect(changes.at(-1)).toEqual(['x = 2'])
  })

  it('running a cell shows its streamed stdout and result', async () => {
    const { client, respondToNextExec } = makeTestKernel()
    render(
      <NotebookView ns="softmax" referenceCells={[]} userCells={['1 + 1']} onUserCellsChange={() => {}} kernel={client} />,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Run cell' }))
    await respondToNextExec('2')

    expect(await screen.findByText('1', { selector: '.notebook-cell-output-stdout' })).toBeInTheDocument()
    expect(await screen.findByText('2', { selector: '.notebook-cell-output-result' })).toBeInTheDocument()
    expect(await screen.findByText('[1]')).toBeInTheDocument()
  })

  it('shows the restart notice after the kernel is interrupted', async () => {
    const { client } = makeTestKernel()
    render(
      <NotebookView ns="softmax" referenceCells={[]} userCells={['x = 1']} onUserCellsChange={() => {}} kernel={client} />,
    )
    expect(screen.queryByText(/restarted/i)).not.toBeInTheDocument()
    client.interrupt()
    expect(await screen.findByText('Python restarted — re-run cells.')).toBeInTheDocument()
  })


  it('"Wrap code" toggles wrapping for every cell and is remembered on this device (PLAN §16.2 item 9)', async () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    const { client } = makeTestKernel()
    render(<NotebookView ns="wrap" referenceCells={['x = 1']} userCells={['y = 2']} onUserCellsChange={() => {}} kernel={client} />)
    const toggle = screen.getByRole('button', { name: /Wrap code/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await userEvent.setup().click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(storage.getItem('poutine.learn.wrapCode.v1')).toBe('false')
    vi.unstubAllGlobals()
  })
})
