import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { NotebookCell } from './NotebookCell'
import { appendOutput, createCellState, finishRun, startRun } from './notebookModel'

describe('NotebookCell', () => {
  it('renders a reference cell as read-only study code with no Run button', async () => {
    render(<NotebookCell cell={createCellState('r1', 'x = 1', { isReference: true })} onChange={() => {}} onRun={() => {}} />)
    await screen.findByLabelText('Reference cell code editor')
    expect(screen.queryByRole('button', { name: 'Run cell' })).not.toBeInTheDocument()
  })

  it('shows an empty prompt for a fresh, never-run cell', () => {
    render(<NotebookCell cell={createCellState('c1', 'x = 1')} onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('[ ]')).toBeInTheDocument()
  })

  it('shows a running prompt while the cell executes', () => {
    const cell = startRun(createCellState('c1', 'x = 1'))
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('[*]')).toBeInTheDocument()
  })

  it('shows the exec count after a run finishes', () => {
    const cell = finishRun(createCellState('c1', 'x = 1'), 3)
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('[3]')).toBeInTheDocument()
  })

  it('calls onRun when the run button is clicked', async () => {
    const onRun = vi.fn()
    render(<NotebookCell cell={createCellState('c1', 'x = 1')} onChange={() => {}} onRun={onRun} />)
    // The editor (and the Run/Reset buttons passed into it as `actions`)
    // loads lazily — see NotebookCell.tsx's comment on why.
    await userEvent.click(await screen.findByRole('button', { name: 'Run cell' }))
    expect(onRun).toHaveBeenCalledTimes(1)
  })

  it('disables the run button when disabled is set', async () => {
    render(<NotebookCell cell={createCellState('c1', 'x = 1')} disabled onChange={() => {}} onRun={() => {}} />)
    expect(await screen.findByRole('button', { name: 'Run cell' })).toBeDisabled()
  })



  it('renders stdout and stderr streams in separate blocks', () => {
    let cell = createCellState('c1', 'print(1)')
    cell = appendOutput(cell, { kind: 'stream', name: 'stdout', text: 'hello\n' })
    cell = appendOutput(cell, { kind: 'stream', name: 'stderr', text: 'warn\n' })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('hello')).toBeInTheDocument()
    expect(screen.getByText('warn')).toBeInTheDocument()
  })

  it('renders a result repr', () => {
    let cell = createCellState('c1', '1 + 1')
    cell = appendOutput(cell, { kind: 'result', repr: '2' })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('renders an unexplained error with its traceback, as an alert', () => {
    let cell = createCellState('c1', 'boom()')
    cell = appendOutput(cell, {
      kind: 'error',
      ename: 'RuntimeError',
      evalue: 'something odd happened',
      traceback: ['Traceback (most recent call last):', '  File "<cell>", line 1, in <module>'],
    })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('RuntimeError: something odd happened')
    expect(alert).toHaveTextContent('Traceback (most recent call last):')
  })

  it('explains a known error in plain English, with the traceback collapsed beneath', async () => {
    let cell = createCellState('c1', 'a = torch.ones(4, 3)\nb = torch.ones(4, 3)\na @ b')
    cell = appendOutput(cell, {
      kind: 'error',
      ename: 'RuntimeError',
      evalue: 'mat1 and mat2 shapes cannot be multiplied (4x3 and 4x3)',
      traceback: ['Traceback (most recent call last):', '  File "<cell>", line 3, in <module>', '    a @ b'],
    })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('on line 3')
    expect(alert).toHaveTextContent('the inner sizes must match — here they are 3 and 4')
    expect(alert).toHaveTextContent('Try: Make the inner sizes equal')
    // Both shapes drawn with the shape visual.
    expect(within(alert).getByText('first: (4, 3) -> second: (4, 3) via matmul')).toBeInTheDocument()
    expect(alert).not.toHaveTextContent('Traceback (most recent call last):')
    await userEvent.click(screen.getByRole('button', { name: 'Show the full error' }))
    expect(alert).toHaveTextContent('Traceback (most recent call last):')
    expect(alert).toHaveTextContent('RuntimeError: mat1 and mat2 shapes cannot be multiplied (4x3 and 4x3)')
  })

  it('points a NameError at the notebook cell that has not run yet', () => {
    let cell = createCellState('c2', 'print(scores)')
    cell = appendOutput(cell, { kind: 'error', ename: 'NameError', evalue: "name 'scores' is not defined", traceback: [] })
    render(
      <NotebookCell
        cell={cell}
        errorContext={{ cells: [{ label: 'Notebook cell 1', code: 'scores = torch.tensor([1.0, 2.0])', hasRun: false }] }}
        onChange={() => {}}
        onRun={() => {}}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Run Notebook cell 1 first')
  })

  it('lists supported alternatives for an unsupported minitorch call', async () => {
    let cell = createCellState('c1', 'x.viewz(2)')
    cell = appendOutput(cell, {
      kind: 'error',
      ename: 'UnsupportedError',
      evalue: 'minitorch does not support Tensor.viewz — the lessons only use the subset in TORCH_SUBSET.md',
      traceback: [],
    })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText('view')).toBeInTheDocument()
    await userEvent.click(within(alert).getByRole('button', { name: /Show everything a tensor supports here/ }))
    expect(alert).toHaveTextContent('masked_fill')
  })

  it('shows a tensor result with its shape badge, dim letters and a heatmap on click', async () => {
    let cell = createCellState('c1', 'x = torch.ones(2, 3, 4)\nx')
    cell = appendOutput(cell, {
      kind: 'result',
      repr: 'tensor([[[1., 1., 1., 1.], ...]])',
      tensor: { shape: [2, 3, 4], dtype: 'torch.float32', preview: [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]] },
    })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    const badge = screen.getByRole('button', { name: /Tensor \(2, 3, 4\) \(B, T, C\), float32/ })
    expect(badge).toHaveTextContent('(2, 3, 4)')
    expect(badge).toHaveTextContent('B T C')
    expect(badge).toHaveAttribute('title', expect.stringContaining('B = batch'))
    expect(badge).toHaveAttribute('aria-expanded', 'false')
    expect(document.querySelector('.learn-viz-matrix, .notebook-tensor-heatmap')).toBeNull()
    await userEvent.click(badge)
    expect(badge).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('slice [0, :, :] — all values')).toBeInTheDocument()
    expect(screen.getByText('tensor([[[1., 1., 1., 1.], ...]])')).toBeInTheDocument()
  })

  it('renders a display output through VizRenderer', () => {
    let cell = createCellState('c1', 'lab.plot([1, 2])')
    cell = appendOutput(cell, {
      kind: 'display',
      viz: { primitive: 'line', params: { series: [{ label: 'y', x: [0, 1], y: [1, 2] }] } },
    })
    render(<NotebookCell cell={cell} onChange={() => {}} onRun={() => {}} />)
    // LineViz renders an <svg>; absence of the viz error box is the signal
    // that VizRenderer accepted and rendered the spec.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(document.querySelector('svg')).toBeInTheDocument()
  })
})
