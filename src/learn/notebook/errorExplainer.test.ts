// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { definesName, errorLine, explainError, supportedNames, type ErrorExplanation } from './errorExplainer'
import { validateVizSpec } from '../viz/spec'
import captured from './__fixtures__/pythonErrors.json' with { type: 'json' }
import { at } from '../../test/at';

type Captured = { ename: string; evalue: string } | null
const cases = captured.cases as Record<string, { code: string; minitorch: Captured; torch?: Captured }>

/** Every captured error for `id`, from minitorch and (when captured) real PyTorch. */
function real(id: string): { backend: string; ename: string; evalue: string }[] {
  const entry = cases[id]
  if (!entry) throw new Error(`no captured case ${id}`)
  const out: { backend: string; ename: string; evalue: string }[] = []
  for (const backend of ['minitorch', 'torch'] as const) {
    const error = entry[backend]
    if (error) out.push({ backend, ...error })
  }
  if (out.length === 0) throw new Error(`case ${id} raised nothing`)
  return out
}

function explainEach(id: string): ErrorExplanation[] {
  return real(id).map((error) => {
    const explanation = explainError(error)
    if (!explanation) throw new Error(`${error.backend} ${id} not explained: ${error.ename}: ${error.evalue}`)
    if (explanation.shapes) expect(validateVizSpec({ primitive: 'shape', params: explanation.shapes })).toEqual([])
    return explanation
  })
}

describe('explainError against real minitorch and PyTorch messages', () => {
  it('has captured the same cases from both backends', () => {
    expect(captured.captured.torch).toBeTruthy()
    expect(at(cases, 'matmul-2d').torch).toEqual(at(cases, 'matmul-2d').minitorch)
  })

  it('matmul: names both shapes and the mismatched inner sizes', () => {
    for (const e of explainEach('matmul-2d')) {
      expect(e.kind).toBe('matmul')
      expect(e.summary).toContain('(4, 3) grid by a (4, 3) grid')
      expect(e.summary).toContain('here they are 3 and 4')
      expect(e.fix).toContain('`.T`')
      expect(e.shapes?.tensors.map((t) => t.shape)).toEqual([
        [4, 3],
        [4, 3],
      ])
    }
    for (const id of ['matmul-fn', 'matmul-linear', 'matmul-3d-by-2d', 'matmul-batched', 'matmul-1d']) {
      for (const e of explainEach(id)) expect(e.kind).toBe('matmul')
    }
    const batched = at(explainEach('matmul-batched'), 0)
    expect(batched.summary).toContain('4 columns')
    expect(batched.summary).toContain('5 rows')
    expect(at(explainEach('matmul-linear'), 0).fix).toContain('nn.Linear')
  })

  it('broadcasting: the dimension and both sizes', () => {
    for (const id of ['broadcast', 'broadcast-3d']) {
      for (const e of explainEach(id)) expect(e.kind).toBe('broadcast')
    }
    const e = at(explainEach('broadcast'), 0)
    expect(e.summary).toContain('At dimension 1 one has 3 and the other 4')
    expect(e.shapes?.op).toBe('broadcast')
  })

  it('view/reshape: counts the numbers and suggests shapes that fit', () => {
    const view = at(explainEach('view'), 0)
    expect(view.kind).toBe('view')
    expect(view.summary).toContain('has 6 numbers, but (4, 2) needs 8')
    expect(view.fix).toBe('Pick sizes that multiply to 6, such as (2, 3) or (3, 2).')
    const infer = at(explainEach('view-infer'), 0)
    expect(infer.summary).toContain("6 isn't a multiple of 4")
    expect(at(explainEach('reshape'), 0).fix).toBe('Pick sizes that multiply to 6, such as (6,).')
  })

  it('index out of range: tensors, lists and embeddings', () => {
    const tensor = at(explainEach('index-tensor'), 0)
    expect(tensor.summary).toContain('Dimension 0 has 3 entries, numbered 0 to 2')
    expect(at(explainEach('index-tensor-dim1'), 0).summary).toContain('Dimension 1 has 3 entries')
    expect(at(explainEach('index-list'), 0).summary).toContain('past the end of a list')
    expect(at(explainEach('index-embedding'), 0).summary).toContain('embedding table')
  })

  it('dim out of range: how many dims there are, and dim=-1', () => {
    for (const id of ['dim-sum', 'dim-softmax']) {
      const e = at(explainEach(id), 0)
      expect(e.kind).toBe('dim')
      expect(e.summary).toContain('This tensor has 2 dimensions, numbered 0, 1')
      expect(e.fix).toContain('dim=-1')
    }
  })

  it('unsupported minitorch calls: names the call and suggests supported ones', () => {
    const torchFft = at(explainEach('unsupported-torch'), 0)
    expect(torchFft.kind).toBe('unsupported')
    expect(torchFft.summary).toContain('`torch.fft`')
    expect(torchFft.unsupported).toMatchObject({ namespace: 'torch', name: 'fft' })
    const expand = at(explainEach('unsupported-tensor'), 0)
    expect(expand.unsupported).toMatchObject({ namespace: 'Tensor', name: 'expand' })
    const conv = at(explainEach('unsupported-nn'), 0)
    expect(conv.unsupported?.namespace).toBe('torch.nn')
    expect(explainError({ ename: 'UnsupportedError', evalue: 'minitorch does not support Tensor.viewz — the lessons only use the subset in TORCH_SUBSET.md' })?.unsupported?.suggestions).toContain('view')
  })

  it('dtype mismatches (long vs float), from both backends', () => {
    for (const id of ['dtype-embedding', 'dtype-matmul', 'dtype-cross-entropy', 'dtype-index']) {
      for (const e of explainEach(id)) expect(e.kind).toBe('dtype')
    }
    expect(at(explainEach('dtype-embedding'), 0).fix).toContain('.long()')
    for (const e of explainEach('dtype-matmul')) {
      expect(e.summary).toContain('`float`, the other `long`')
      expect(e.fix).toContain('.float()')
    }
    // minitorch reports float cross-entropy targets as unsupported; both explain it as a dtype problem.
    for (const e of explainEach('dtype-cross-entropy')) expect(e.fix).toContain('targets.long()')
  })

  it('cat/stack, .item(), KeyError and division by zero', () => {
    expect(at(explainEach('cat'), 0).summary).toContain('Tensor number 1 has 4 where the first has 3')
    expect(at(explainEach('stack'), 0).shapes?.tensors.map((t) => t.shape)).toEqual([[3], [4]])
    expect(at(explainEach('item'), 0).summary).toContain('holds 3 numbers')
    expect(at(explainEach('key'), 0).summary).toBe("The dictionary has no key ('o', 'x').")
    expect(at(explainEach('zero-division'), 0).kind).toBe('zero-division')
  })

  it('explains every captured case', () => {
    for (const id of Object.keys(cases)) explainEach(id)
  })
})

describe('NameError: a name from a cell that has not run', () => {
  const nameError = at(real('name'), 0)

  it('says "run the cell above first" when an unrun cell defines it', () => {
    const e = explainError(
      { ename: 'NameError', evalue: "name 'undefined_thing' is not defined" },
      { cells: [{ label: 'Notebook cell 1', code: 'undefined_thing = torch.ones(3)', hasRun: false }] },
    )
    expect(e?.summary).toContain("is set in Notebook cell 1, which hasn't run yet")
    expect(e?.fix).toBe('Run Notebook cell 1 first (Run all runs every cell in order).')
    expect(nameError.evalue).toBe("name 'undefined_thing' is not defined")
  })

  it('suspects a restart when the defining cell did run', () => {
    const e = explainError(
      { ename: 'NameError', evalue: "name 'x' is not defined" },
      { cells: [{ label: 'Notebook cell 2', code: 'x = 1', hasRun: true }] },
    )
    expect(e?.summary).toContain('Python restarted')
  })

  it('in an exercise check, spots a function renamed away from the starter', () => {
    const e = explainError(
      { ename: 'NameError', evalue: "name 'softmax' is not defined" },
      { exercise: { starter: 'def softmax(z):\n    ...', code: 'def my_softmax(z):\n    return z' } },
    )
    expect(e?.summary).toBe('The check calls `softmax`, but your code no longer defines it — the starter did.')
    expect(e?.fix).toContain('Keep the name from the starter')
  })

  it('does not blame a rename when the learner kept the name', () => {
    const e = explainError(
      { ename: 'NameError', evalue: "name 'helper' is not defined" },
      { exercise: { starter: 'def softmax(z):\n    ...', code: 'def softmax(z):\n    return helper(z)' } },
    )
    expect(e?.summary).toContain("Python doesn't know `helper` yet")
  })

  it('falls back to spelling / common imports', () => {
    expect(explainError(nameError)?.fix).toContain('Check the spelling')
    expect(explainError({ ename: 'NameError', evalue: "name 'np' is not defined" })?.fix).toContain('import numpy as np')
  })
})

describe('definesName', () => {
  it('finds assignments, defs, loops, imports and with-as', () => {
    expect(definesName('x = 1', 'x')).toBe(true)
    expect(definesName('a, x = 1, 2', 'x')).toBe(true)
    expect(definesName('x: int = 3', 'x')).toBe(true)
    expect(definesName('def softmax(z):\n    return z', 'softmax')).toBe(true)
    expect(definesName('class Head(nn.Module):', 'Head')).toBe(true)
    expect(definesName('for i, tok in enumerate(ids):', 'tok')).toBe(true)
    expect(definesName('import numpy as np', 'np')).toBe(true)
    expect(definesName('from math import sqrt, exp', 'exp')).toBe(true)
    expect(definesName('with torch.no_grad() as g:', 'g')).toBe(true)
  })

  it('ignores uses, comparisons, keyword args and subscript assignment', () => {
    expect(definesName('print(x)', 'x')).toBe(false)
    expect(definesName('x == 1', 'x')).toBe(false)
    expect(definesName('f(x=1)', 'x')).toBe(false)
    expect(definesName('d[x] = 1', 'x')).toBe(false)
    expect(definesName('xy = 1', 'x')).toBe(false)
  })
})

describe('syntax errors and unknown errors', () => {
  it('points at the line of a syntax error', () => {
    const e = explainError({ ename: 'SyntaxError', evalue: "'(' was never closed (<cell>, line 2)" })
    expect(e?.summary).toBe("Python couldn't read the code on line 2, so nothing ran.")
    expect(explainError({ ename: 'IndentationError', evalue: 'unexpected indent (<cell>, line 3)' })?.summary).toContain('line 3')
  })

  it('returns null for errors it has nothing useful to say about', () => {
    expect(explainError({ ename: 'RuntimeError', evalue: 'something odd happened' })).toBeNull()
  })
})

describe('errorLine', () => {
  it('returns the last <cell> frame line', () => {
    expect(
      errorLine([
        'Traceback (most recent call last):',
        '  File "<cell>", line 5, in <module>',
        '  File "<cell>", line 2, in f',
      ]),
    ).toBe(2)
    expect(errorLine([])).toBeNull()
  })
})

describe('supportedNames', () => {
  it('reads the generated supported-API list', () => {
    expect(supportedNames('torch')).toContain('softmax')
    expect(supportedNames('Tensor')).toContain('view')
    expect(supportedNames('Tensor')).not.toContain('expand')
  })
})
