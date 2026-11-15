import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotebookView } from './NotebookView'
import { NotebookCell, SLIDER_RERUN_DEBOUNCE_MS } from './NotebookCell'
import { createCellState, startRun } from './notebookModel'
import { KernelClient, type WorkerLike } from '../kernel/kernelClient'
import type { KernelExecMessage, KernelRequest, KernelResponse, KernelTraceMessage, TraceStep } from '../kernel/kernelProtocol'
import { at } from '../../test/at';

/** v9 sandbox features (PLAN §14.3 S2–S5) through the real KernelClient and a fake worker. */

class FakeWorker implements WorkerLike {
  posted: KernelRequest[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  postMessage(message: unknown): void {
    const msg = message as KernelRequest
    this.posted.push(msg)
    if (msg.type === 'init') queueMicrotask(() => this.emit({ type: 'ready', pyodide: '0', numpy: '0', ms: 1 }))
  }

  terminate(): void {}

  emit(data: KernelResponse): void {
    this.onmessage?.({ data } as MessageEvent)
  }
}

function makeKernel() {
  let worker: FakeWorker | null = null
  const client = new KernelClient({
    createWorker: () => {
      worker = new FakeWorker()
      return worker
    },
    baseUrl: '/base/',
  })
  async function next<T extends KernelRequest>(type: T['type'], seen: Set<string>): Promise<T> {
    let found: T | undefined
    await waitFor(() => {
      found = worker?.posted.find((m) => m.type === type && !seen.has((m as { id: string }).id)) as T | undefined
      if (!found) throw new Error(`no ${type} yet`)
    })
    seen.add((found as unknown as { id: string }).id)
    return found as T
  }
  const seen = new Set<string>()
  return {
    client,
    worker: () => worker as FakeWorker,
    nextExec: () => next<KernelExecMessage>('exec', seen),
    nextTrace: () => next<KernelTraceMessage>('trace', seen),
  }
}

const n = (repr: string) => ({ repr, kind: 'number' as const })

const BPE_STEPS: TraceStep[] = [
  { line: 1, locals: { pairs: { repr: '{}', kind: 'dict' } } },
  { line: 2, locals: { pairs: { repr: '{}', kind: 'dict' }, w: { repr: "'low'", kind: 'str' } } },
  { line: 3, locals: { pairs: { repr: "{('l', 'o'): 1}", kind: 'dict' }, w: { repr: "'low'", kind: 'str' } } },
  {
    line: 4,
    locals: {
      pairs: { repr: "{('l', 'o'): 1}", kind: 'dict' },
      w: { repr: "'low'", kind: 'str' },
      x: { repr: 'tensor of shape (2, 3, 4), float32', kind: 'tensor', shape: [2, 3, 4] },
    },
  },
]

afterEach(() => {
  vi.useRealTimers()
})

describe('step-through trace (S3)', () => {
  it('sends a trace, then steps through lines and variables with the line highlighted and the editor read-only', async () => {
    const kernel = makeKernel()
    const code = "pairs = {}\nw = 'low'\npairs[('l', 'o')] = 1\nx = torch.ones(2, 3, 4)"
    render(<NotebookView ns="bpe" referenceCells={[]} userCells={[code]} onUserCellsChange={() => {}} kernel={kernel.client} />)

    await userEvent.click(await screen.findByRole('button', { name: 'Step through' }))
    const trace = await kernel.nextTrace()
    expect(trace).toMatchObject({ ns: 'bpe', code, maxSteps: 300 })
    act(() => {
      kernel.worker().emit({ type: 'trace-result', id: trace.id, steps: BPE_STEPS, truncated: false })
    })

    const panel = await screen.findByRole('region', { name: 'Step through' })
    expect(within(panel).getByText('Step 1 of 4')).toBeInTheDocument()
    expect(document.querySelector('.cm-highlighted-line')).toHaveTextContent('pairs = {}')
    expect(screen.getByLabelText('Notebook cell 1 code editor')).toHaveAttribute('contenteditable', 'false')
    expect(screen.getByRole('button', { name: 'Run cell' })).toBeDisabled()

    await userEvent.click(within(panel).getByRole('button', { name: 'Next step' }))
    await userEvent.click(within(panel).getByRole('button', { name: 'Next step' }))
    expect(within(panel).getByText('Step 3 of 4')).toBeInTheDocument()
    await waitFor(() => expect(document.querySelector('.cm-highlighted-line')).toHaveTextContent("pairs[('l', 'o')] = 1"))
    const pairsRow = within(panel).getByRole('row', { name: /pairs/ })
    expect(pairsRow).toHaveAttribute('data-change', 'changed')
    expect(pairsRow).toHaveTextContent("{('l', 'o'): 1}")
    expect(within(panel).getByRole('row', { name: /^w/ })).toHaveAttribute('data-change', 'same')

    // The step slider jumps straight to a step; tensors show a shape badge.
    fireEvent.change(within(panel).getByRole('slider'), { target: { value: '3' } })
    expect(within(panel).getByText('Step 4 of 4')).toBeInTheDocument()
    const xRow = within(panel).getByRole('row', { name: /^x/ })
    expect(xRow).toHaveAttribute('data-change', 'new')
    expect(xRow).toHaveTextContent('(2, 3, 4)')
    expect(xRow).toHaveTextContent('B T C')

    await userEvent.click(within(panel).getByRole('button', { name: 'Stop stepping' }))
    expect(screen.queryByRole('region', { name: 'Step through' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Notebook cell 1 code editor')).toHaveAttribute('contenteditable', 'true'))
    expect(document.querySelector('.cm-highlighted-line')).toBeNull()
  })

  it('shows a truncated trace, its printed output and its error at the last step', async () => {
    const kernel = makeKernel()
    render(<NotebookView ns="loop" referenceCells={[]} userCells={['i = 0\nwhile True:\n    i += 1']} onUserCellsChange={() => {}} kernel={kernel.client} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Step through' }))
    const trace = await kernel.nextTrace()
    act(() => {
      const w = kernel.worker()
      w.emit({ type: 'stream', id: trace.id, name: 'stdout', text: 'hello\n' })
      w.emit({ type: 'error', id: trace.id, ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: [] })
      w.emit({ type: 'trace-result', id: trace.id, steps: [{ line: 1, locals: { i: n('0') } }, { line: 3, locals: { i: n('1') } }], truncated: true })
    })
    const panel = await screen.findByRole('region', { name: 'Step through' })
    expect(within(panel).queryByText(/Stopped after 300 steps/)).not.toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Next step' }))
    expect(within(panel).getByText(/Stopped after 300 steps/)).toBeInTheDocument()
    expect(within(panel).getByText('hello')).toBeInTheDocument()
    expect(within(panel).getByRole('alert')).toHaveTextContent('Dividing by zero has no answer.')
  })
})

describe('sliders (S2)', () => {
  it('rewrites the code as the slider moves and re-runs the cell once the drag pauses', async () => {
    const kernel = makeKernel()
    const saved: string[][] = []
    render(
      <NotebookView
        ns="temperature"
        referenceCells={[]}
        userCells={['temperature = 0.7  # @slider 0.1..2.0\nprint(temperature)']}
        onUserCellsChange={(cells) => saved.push(cells)}
        kernel={kernel.client}
      />,
    )
    const slider = screen.getByRole('slider', { name: /temperature/ })
    expect(slider).toHaveValue('0.7')
    fireEvent.change(slider, { target: { value: '1.2' } })
    fireEvent.change(slider, { target: { value: '1.5' } })
    expect(saved.at(-1)).toEqual(['temperature = 1.5  # @slider 0.1..2.0\nprint(temperature)'])
    expect(screen.getByText('1.5', { selector: 'output' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Notebook cell 1 code editor')).toHaveTextContent('temperature = 1.5'))

    const exec = await kernel.nextExec() // the Run tab's own warm-up is not part of NotebookView
    expect(exec.code).toBe('temperature = 1.5  # @slider 0.1..2.0\nprint(temperature)')
    act(() => {
      kernel.worker().emit({ type: 'stream', id: exec.id, name: 'stdout', text: '1.5\n' })
      kernel.worker().emit({ type: 'done', id: exec.id, ms: 1 })
    })
    expect(await screen.findByText('1.5', { selector: '.notebook-cell-output-stdout' })).toBeInTheDocument()
    expect(kernel.worker().posted.filter((m) => m.type === 'exec')).toHaveLength(1)
  })

  it('debounces re-runs by ~150 ms and waits for a running cell to finish', () => {
    vi.useFakeTimers()
    const onRun = vi.fn()
    const onChange = vi.fn()
    const code = 'k = 3  # @slider 1..10\nk * 2'
    const { rerender } = render(<NotebookCell cell={startRun(createCellState('c', code))} onChange={onChange} onRun={onRun} />)
    fireEvent.change(screen.getByRole('slider', { name: /k/ }), { target: { value: '7' } })
    expect(onChange).toHaveBeenLastCalledWith('k = 7  # @slider 1..10\nk * 2')
    act(() => {
      vi.advanceTimersByTime(SLIDER_RERUN_DEBOUNCE_MS - 1)
    })
    expect(onRun).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    // Still running: the re-run waits.
    expect(onRun).not.toHaveBeenCalled()
    rerender(<NotebookCell cell={createCellState('c', 'k = 7  # @slider 1..10\nk * 2')} onChange={onChange} onRun={onRun} />)
    expect(onRun).toHaveBeenCalledWith('k = 7  # @slider 1..10\nk * 2')
    expect(onRun).toHaveBeenCalledTimes(1)
  })

  it('renders one slider per annotated line', () => {
    render(
      <NotebookCell
        cell={createCellState('c', 'a = 1  # @slider 0..5\nb = 0.5  # @slider 0.0..1.0\nprint(a, b)')}
        onChange={() => {}}
        onRun={() => {}}
      />,
    )
    expect(screen.getAllByRole('slider')).toHaveLength(2)
    expect(screen.getByRole('slider', { name: /a/ })).toHaveAttribute('step', '1')
  })
})

describe('tensor results and errors through the kernel (S4, S5)', () => {
  it('shows a shape badge for a tensor-valued result', async () => {
    const kernel = makeKernel()
    render(<NotebookView ns="t" referenceCells={[]} userCells={['logits = torch.zeros(1, 2, 3)\nlogits']} onUserCellsChange={() => {}} kernel={kernel.client} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Run cell' }))
    const exec = await kernel.nextExec()
    act(() => {
      kernel.worker().emit({
        type: 'result',
        id: exec.id,
        repr: 'tensor([[[0., 0., 0.],\n         [0., 0., 0.]]])',
        tensor: { shape: [1, 2, 3], dtype: 'torch.float32', preview: [[0, 0, 0], [0, 0, 0]] },
      })
      kernel.worker().emit({ type: 'done', id: exec.id, ms: 1 })
    })
    const badge = await screen.findByRole('button', { name: /Tensor \(1, 2, 3\) \(B, T, V\)/ })
    expect(badge).toHaveTextContent('(1, 2, 3)B T Vfloat32')
  })

  it('tells a NameError to run the earlier cell that sets the name', async () => {
    const kernel = makeKernel()
    render(
      <NotebookView
        ns="n"
        referenceCells={[]}
        userCells={['scores = torch.tensor([1.0, 2.0])', 'torch.softmax(scores, dim=-1)']}
        onUserCellsChange={() => {}}
        kernel={kernel.client}
      />,
    )
    const second = at(await screen.findAllByRole('button', { name: 'Run cell' }), 1)
    await userEvent.click(second)
    const exec = await kernel.nextExec()
    act(() => {
      kernel.worker().emit({ type: 'error', id: exec.id, ename: 'NameError', evalue: "name 'scores' is not defined", traceback: [] })
      kernel.worker().emit({ type: 'done', id: exec.id, ms: 1 })
    })
    expect(await screen.findByRole('alert')).toHaveTextContent("`scores` is set in Notebook cell 1, which hasn't run yet".replace(/`/g, ''))
  })
})
