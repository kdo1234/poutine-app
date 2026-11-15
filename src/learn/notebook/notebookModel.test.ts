// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  appendOutput,
  createCellState,
  editCell,
  finishRun,
  markAllStale,
  nextCellId,
  parseNotebookCells,
  restoreCell,
  serializeNotebookCells,
  splitPercentCells,
  startRun,
} from './notebookModel'
import { at } from '../../test/at';

describe('parseNotebookCells', () => {
  it('returns an empty array for blank input', () => {
    expect(parseNotebookCells('')).toEqual([])
    expect(parseNotebookCells('   \n  ')).toEqual([])
  })

  it('extracts fenced python blocks from markdown', () => {
    const md = [
      'Some notes about softmax.',
      '',
      '```python',
      'import torch',
      'torch.softmax(x, dim=-1)',
      '```',
      '',
      'More notes.',
      '',
      '```python',
      'x = 1',
      '```',
    ].join('\n')

    expect(parseNotebookCells(md)).toEqual(['import torch\ntorch.softmax(x, dim=-1)', 'x = 1'])
  })

  it('ignores non-python fenced blocks', () => {
    const md = ['```toml', 'a = 1', '```', '```python', 'b = 2', '```'].join('\n')
    expect(parseNotebookCells(md)).toEqual(['b = 2'])
  })

  it('falls back to # %% splitting when there are no fenced blocks', () => {
    const source = ['x = 1', '# %%', 'y = 2', '# %% cell 3', 'z = 3'].join('\n')
    expect(parseNotebookCells(source)).toEqual(['x = 1', 'y = 2', 'z = 3'])
  })

  it('treats plain code with no markers as a single cell', () => {
    expect(parseNotebookCells('x = 1\ny = 2')).toEqual(['x = 1\ny = 2'])
  })
})

describe('splitPercentCells', () => {
  it('splits on # %% markers, dropping empty leading/trailing segments', () => {
    const source = '# %%\na = 1\n# %%\nb = 2\n'
    expect(splitPercentCells(source)).toEqual(['a = 1', 'b = 2'])
  })

  it('keeps content before the first marker as its own cell', () => {
    const source = 'import torch\n# %%\nx = 1\n'
    expect(splitPercentCells(source)).toEqual(['import torch', 'x = 1'])
  })

  it('returns an empty array for a marker-only or empty source', () => {
    expect(splitPercentCells('# %%\n# %%\n')).toEqual([])
    expect(splitPercentCells('')).toEqual([])
  })
})

describe('serializeNotebookCells', () => {
  it('round-trips through parseNotebookCells', () => {
    const cells = ['import torch', 'x = torch.tensor([1.0, 2.0])\nx.sum()']
    const md = serializeNotebookCells(cells)
    expect(parseNotebookCells(md)).toEqual(cells)
  })

  it('returns an empty string for no cells', () => {
    expect(serializeNotebookCells([])).toBe('')
  })

  it('separates cells with a blank line between fences', () => {
    const md = serializeNotebookCells(['a = 1', 'b = 2'])
    expect(md).toBe('```python\na = 1\n```\n\n```python\nb = 2\n```\n')
  })
})

describe('cell state helpers', () => {
  it('createCellState defaults to editable with no outputs', () => {
    const cell = createCellState('c1', 'x = 1')
    expect(cell).toMatchObject({ id: 'c1', code: 'x = 1', outputs: [], running: false, execCount: null, isReference: false })
  })

  it('createCellState can start non-editable (a reference cell)', () => {
    const cell = createCellState('ref1', 'x = 1', { isReference: true })
    expect(cell.isReference).toBe(true)
  })

  it('editCell updates code without touching originalCode', () => {
    const cell = createCellState('c1', 'x = 1', { isReference: true })
    const edited = editCell(cell, 'x = 2')
    expect(edited.code).toBe('x = 2')
    expect(edited.originalCode).toBe('x = 1')
  })

  it('restoreCell puts a reference cell back to its original code and clears run state', () => {
    let cell = createCellState('ref1', 'x = 1', { isReference: true })
    cell = editCell(cell, 'x = 999')
    cell = startRun(cell)
    cell = appendOutput(cell, { kind: 'result', repr: '999' })
    cell = finishRun(cell, 1)

    const restored = restoreCell(cell)
    expect(restored.code).toBe('x = 1')
    expect(restored.outputs).toEqual([])
    expect(restored.running).toBe(false)
    expect(restored.execCount).toBeNull()
  })

  it('startRun clears prior outputs and sets running', () => {
    let cell = createCellState('c1', 'x = 1')
    cell = appendOutput(cell, { kind: 'stream', name: 'stdout', text: 'old\n' })
    cell = startRun(cell)
    expect(cell.running).toBe(true)
    expect(cell.outputs).toEqual([])
  })

  it('appendOutput accumulates outputs in order', () => {
    let cell = createCellState('c1', 'print(1)')
    cell = appendOutput(cell, { kind: 'stream', name: 'stdout', text: '1\n' })
    cell = appendOutput(cell, { kind: 'result', repr: '2' })
    expect(cell.outputs).toEqual([
      { kind: 'stream', name: 'stdout', text: '1\n' },
      { kind: 'result', repr: '2' },
    ])
  })

  it('finishRun sets running false and stamps execCount', () => {
    let cell = createCellState('c1', 'x = 1')
    cell = startRun(cell)
    cell = finishRun(cell, 3)
    expect(cell.running).toBe(false)
    expect(cell.execCount).toBe(3)
  })

  it('markAllStale flips running cells to not-running, leaves others untouched', () => {
    const running = startRun(createCellState('c1', 'x'))
    const idle = createCellState('c2', 'y')
    const aSource = markAllStale([running, idle])
    const [, b] = aSource
    const a = at(aSource, 0)
    expect(a.running).toBe(false)
    expect(b).toBe(idle) // untouched reference preserved
  })

  it('nextCellId returns unique, stable-format ids', () => {
    const a = nextCellId()
    const b = nextCellId()
    expect(a).not.toBe(b)
    expect(a).toMatch(/^cell-\d+$/)
  })
})
