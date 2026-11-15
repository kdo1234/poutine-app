import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConceptRunTab } from './ConceptRunTab'
import { pendingSavesSettled, startScheduledSaves } from '../../app/pendingSaves'
import { KernelClient, type WorkerLike } from '../kernel/kernelClient'
import type { KernelExecMessage, KernelRequest, KernelResponse, KernelTestErrorInfo, KernelTestMessage } from '../kernel/kernelProtocol'
import type { PackConcept } from '../domain/packTypes.ts'
import { at } from '../../test/at';

class FakeWorker implements WorkerLike {
  posted: KernelRequest[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null

  postMessage(message: unknown): void {
    const msg = message as KernelRequest
    this.posted.push(msg)
    if (msg.type === 'init') {
      // Auto-ready, like the real worker would, without the test needing to
      // orchestrate it — every test here cares about exec/test traffic, not
      // the init handshake itself.
      queueMicrotask(() => this.emit({ type: 'ready', pyodide: '0.0.0', numpy: '0.0.0', ms: 1 }))
    }
  }

  terminate(): void {}

  emit(data: KernelResponse): void {
    this.onmessage?.({ data } as MessageEvent)
  }
}

function makeTestKernel() {
  let worker: FakeWorker | null = null
  const answeredIds = new Set<string>()
  const client = new KernelClient({
    createWorker: () => {
      worker = new FakeWorker()
      return worker
    },
    baseUrl: '/base/',
  })

  async function findUnanswered<T extends KernelRequest>(type: T['type'], match: (m: T) => boolean): Promise<T> {
    await waitFor(() => {
      const w = worker
      if (!w || !w.posted.some((m) => m.type === type && !answeredIds.has((m as { id: string }).id) && match(m as T))) {
        throw new Error(`no unanswered ${type} matching`)
      }
    })
    const w = worker as FakeWorker
    const msg = w.posted.find((m) => m.type === type && !answeredIds.has((m as { id: string }).id) && match(m as T)) as T
    answeredIds.add((msg as unknown as { id: string }).id)
    return msg
  }

  return {
    client,
    /** Answers the first not-yet-answered `exec` whose code matches, with either a repr or an error. */
    async respondExec(codeMatch: string, outcome: { repr?: string } | { error: { ename: string; evalue: string; traceback: string[] } } = {}) {
      const msg = await findUnanswered<KernelExecMessage>('exec', (m) => m.code === codeMatch)
      const w = worker as FakeWorker
      if ('error' in outcome) {
        w.emit({ type: 'error', id: msg.id, ...outcome.error })
      } else if (outcome.repr !== undefined) {
        w.emit({ type: 'result', id: msg.id, repr: outcome.repr })
      }
      w.emit({ type: 'done', id: msg.id, ms: 1 })
    },
    /** Answers the first not-yet-answered `test` whose learner code matches. */
    async respondTest(codeMatch: string, outcome: { passed: boolean; message?: string; error?: KernelTestErrorInfo }) {
      const msg = await findUnanswered<KernelTestMessage>('test', (m) => m.code === codeMatch)
      const w = worker as FakeWorker
      w.emit({ type: 'test-result', id: msg.id, passed: outcome.passed, message: outcome.message, ...(outcome.error ? { error: outcome.error } : {}), ms: 1 })
    },
  }
}

function makeConcept(patch: Partial<PackConcept> & Pick<PackConcept, 'id'>): PackConcept {
  return {
    title: 'Test concept',
    kind: 'math',
    year: 2000,
    origin: '',
    needs: [],
    aliases: [],
    order: 1,
    step: 1,
    phase: 1,
    depth: 1,
    neededBy: null,
    review: 'approved',
    cards: [],
    exercises: [],
    code: [],
    tier: 'core',
    sentence: 'It in one sentence.',
    picture: '',
    how: 'Explains it.',
    workedExample: '',
    nameNote: '- **it**: why it is called that.',
    tryIt: '',
    placeholder: false,
    ...patch,
  }
}

/** Renders a one-exercise Run tab and types '2' into its cell (the notebook save tests). */
async function typeIntoExercise(onSaveNotebook: (markdown: string) => Promise<unknown> | void) {
  const user = userEvent.setup()
  const { client, respondExec } = makeTestKernel()
  const concept = makeConcept({ id: 'softmax', exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'x = 1', solution: '', test: '' }] })
  const view = render(<ConceptRunTab concept={concept} kernel={client} onSaveNotebook={onSaveNotebook} />)
  await respondExec('')
  const editor = await screen.findByLabelText('ex1 exercise cell code editor')
  await user.click(editor)
  await user.type(editor, '2')
  return view
}

describe('ConceptRunTab', () => {
  it('shows a fallback message and starter code when no kernel is available', () => {
    const concept = makeConcept({
      id: 'softmax',
      code: [{ id: 'softmax', source: 'def softmax(z): ...' }],
      exercises: [{ id: 'stable-softmax', prompt: 'Make it stable.', starter: 'def softmax(z):\n    ...', solution: '', test: '' }],
    })
    render(<ConceptRunTab concept={concept} />)
    expect(screen.getByText(/Interactive Python isn't available yet/)).toBeInTheDocument()
    expect(screen.getByText('softmax')).toBeInTheDocument()
    expect(screen.getByText('Make it stable.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check' })).not.toBeInTheDocument()
  })

  it('shows "Python: starting…" until the kernel is ready (PLAN §14.3 S8)', async () => {
    let worker: FakeWorker | null = null
    const client = new KernelClient({
      createWorker: () => {
        worker = new FakeWorker()
        // No auto-ready: this test controls when Python finishes loading.
        worker.postMessage = (message: unknown) => {
          ;(worker as FakeWorker).posted.push(message as KernelRequest)
        }
        return worker
      },
      baseUrl: '/base/',
    })
    render(<ConceptRunTab concept={makeConcept({ id: 'softmax', tryIt: 'print(1)' })} kernel={client} />)
    expect(await screen.findByText('Python: starting…')).toBeInTheDocument()
    act(() => {
      ;(worker as unknown as FakeWorker).emit({ type: 'ready', pyodide: '0', numpy: '0', ms: 1 })
    })
    expect(await screen.findByText('Python: ready')).toBeInTheDocument()
  })

  it('shows the page\'s "Break it" prompts under the notebook (design §11.2)', () => {
    const { client } = makeTestKernel()
    const concept = makeConcept({
      id: 'softmax',
      tryIt: 'print(1)',
      breakIt: ['Delete the `- max` and set one score to `1000`: what prints?', 'Make every score equal.'],
    })
    render(<ConceptRunTab concept={concept} kernel={client} />)
    const section = screen.getByRole('region', { name: 'Break it' })
    expect(within(section).getAllByRole('listitem')).toHaveLength(2)
    expect(within(section).getByText('- max')).toBeInTheDocument()
    expect(section).toHaveTextContent('Make every score equal.')
  })

  it('has no "Break it" section when the page has none', () => {
    const { client } = makeTestKernel()
    render(<ConceptRunTab concept={makeConcept({ id: 'softmax', tryIt: 'print(1)' })} kernel={client} />)
    expect(screen.queryByRole('region', { name: 'Break it' })).not.toBeInTheDocument()
  })

  it('runs an exercise cell against the kernel and shows the result', async () => {
    const user = userEvent.setup()
    const { client, respondExec } = makeTestKernel()
    const concept = makeConcept({
      id: 'softmax',
      exercises: [{ id: 'ex1', prompt: 'Prompt', starter: '1 + 1', solution: '2', test: 'assert True' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} />)

    await respondExec('') // the Run-tab-open warm-up exec
    // The exercise cell's editor (and its Run button) loads lazily. The notebook also seeds a
    // starter cell with its own Run button, so scope the click to the exercise's cell.
    const exerciseEditor = await screen.findByLabelText('ex1 exercise cell code editor')
    const exerciseCell = exerciseEditor.closest('.notebook-cell') as HTMLElement
    await user.click(within(exerciseCell).getByRole('button', { name: 'Run cell' }))
    await respondExec('1 + 1', { repr: '2' })

    expect(await screen.findByText('2')).toBeInTheDocument()
  })

  it('Check shows Passed when the kernel reports the test passed', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const concept = makeConcept({
      id: 'softmax',
      exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'def f(): return 1', solution: 'def f(): return 2', test: 'assert f() == 2' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} />)
    await respondExec('')

    await user.click(screen.getByRole('button', { name: 'Check' }))
    await respondTest('def f(): return 1', { passed: true })

    expect(await screen.findByText('Passed')).toBeInTheDocument()
  })

  it('Check shows Failed with the message when the kernel reports the test failed', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const concept = makeConcept({
      id: 'softmax',
      exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'def f(): return 1', solution: 'def f(): return 2', test: 'assert f() == 2' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} />)
    await respondExec('')

    await user.click(screen.getByRole('button', { name: 'Check' }))
    await respondTest('def f(): return 1', { passed: false, message: 'assert 1 == 2' })

    expect(await screen.findByText('Failed: assert 1 == 2')).toBeInTheDocument()
  })

  it('explains a check that failed with an error, spotting a renamed function', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const concept = makeConcept({
      id: 'softmax',
      exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'def softmax(z):\n    ...', solution: '', test: 'softmax(1)' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} />)
    await respondExec('')

    await user.click(screen.getByRole('button', { name: 'Check' }))
    await respondTest('def softmax(z):\n    ...', {
      passed: false,
      message: "NameError: name 'helper' is not defined",
      error: { ename: 'NameError', evalue: "name 'helper' is not defined", traceback: [], stage: 'test' },
    })

    expect(await screen.findByText('Failed')).toBeInTheDocument()
    expect(screen.getByText('The check ran your code and hit an error:')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent("Python doesn't know helper yet")
  })

  it('saves a failed attempt as a card on request, once (PLAN §16.1 item 4)', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const onSaveMistake = vi.fn().mockResolvedValue(true)
    const concept = makeConcept({
      id: 'softmax',
      title: 'Softmax',
      exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'def f(): return 1', solution: 'def f(): return 2', test: 'assert f() == 2' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} onSaveMistake={onSaveMistake} />)
    await respondExec('')
    await user.click(screen.getByRole('button', { name: 'Check' }))
    await respondTest('def f(): return 1', { passed: false, message: 'assert 1 == 2' })
    await user.click(await screen.findByRole('button', { name: 'Save this mistake as a card' }))
    expect(onSaveMistake).toHaveBeenCalledWith({
      front: expect.stringContaining('def f(): return 1'),
      back: 'assert 1 == 2',
    })
    expect(await screen.findByText(/Saved as a card/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save this mistake as a card' })).toBeNull()
  })

  it('debounces notebook persistence: typing does not save immediately, but does after the debounce window', async () => {
    const onSaveNotebook = vi.fn()
    await typeIntoExercise(onSaveNotebook)

    expect(onSaveNotebook).not.toHaveBeenCalled()
    await waitFor(() => expect(onSaveNotebook).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(at(onSaveNotebook.mock.calls, 0)[0]).toContain('exercise="ex1"')
  })

  // D#1: the pending edit is written at once, before the 800 ms debounce, when the tab closes
  // (unmount) and when quit, a vault switch or a LAN pre-sync flushes (saveAllDirty starts every
  // scheduled save and waits for it).
  it.each([
    ['closing the tab', (unmount: () => void) => { unmount(); return Promise.resolve() }],
    ['quit, a vault switch or a LAN pre-sync', () => { startScheduledSaves(); return pendingSavesSettled() }],
  ])('writes a pending notebook edit at once on %s', async (_label, flush) => {
    let written = ''
    const onSaveNotebook = vi.fn((markdown: string) => new Promise<void>((resolve) => { setTimeout(() => { written = markdown; resolve() }, 0) }))
    const { unmount } = await typeIntoExercise(onSaveNotebook)
    expect(onSaveNotebook).not.toHaveBeenCalled()
    await act(() => flush(unmount))
    await pendingSavesSettled()
    expect(onSaveNotebook).toHaveBeenCalledTimes(1)
    expect(written).toContain('2x = 1')
  })

  it('marks a project concept completed once every exercise passes, without creating cards itself', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const onCompleted = vi.fn()
    const onConceptCompleted = vi.fn()
    const concept = makeConcept({
      id: 'mini-project',
      kind: 'project',
      exercises: [
        { id: 'ex1', prompt: 'One', starter: 'a = 1', solution: '', test: 'assert True' },
        { id: 'ex2', prompt: 'Two', starter: 'b = 1', solution: '', test: 'assert True' },
      ],
    })
    render(<ConceptRunTab concept={concept} kernel={client} onCompleted={onCompleted} onConceptCompleted={onConceptCompleted} />)
    await respondExec('')

    const checkButtons = screen.getAllByRole('button', { name: 'Check' })
    await user.click(at(checkButtons, 0))
    await respondTest('a = 1', { passed: true })
    expect(await screen.findAllByText('Passed')).toHaveLength(1)
    expect(onCompleted).not.toHaveBeenCalled()

    await user.click(at(checkButtons, 1))
    await respondTest('b = 1', { passed: true })

    await waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(1))
    expect(onConceptCompleted).toHaveBeenCalledWith('mini-project')
  })

  it('does not re-fire completion when isDone is already true', async () => {
    const user = userEvent.setup()
    const { client, respondExec, respondTest } = makeTestKernel()
    const onCompleted = vi.fn()
    const concept = makeConcept({
      id: 'mini-project',
      kind: 'project',
      exercises: [{ id: 'ex1', prompt: 'One', starter: 'a = 1', solution: '', test: 'assert True' }],
    })
    render(<ConceptRunTab concept={concept} kernel={client} isDone onCompleted={onCompleted} />)
    await respondExec('')

    await user.click(screen.getByRole('button', { name: 'Check' }))
    await respondTest('a = 1', { passed: true })
    await screen.findByText('Passed')

    expect(onCompleted).not.toHaveBeenCalled()
  })

  it('clears Checking… and the running prompt when the cell deadline fires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      let worker: FakeWorker | null = null
      const client = new KernelClient({
        createWorker: () => {
          const created = new FakeWorker()
          created.postMessage = (message: unknown) => {
            created.posted.push(message as KernelRequest)
          }
          worker = created
          return created
        },
        baseUrl: '/base/',
        // Injected so the test does not wait the production several-minute deadline.
        defaultTimeoutMs: 5_000,
        readyTimeoutMs: 60_000,
      })
      render(<ConceptRunTab concept={makeConcept({
        id: 'softmax',
        tryIt: 'print(1)',
        exercises: [{ id: 'ex1', prompt: 'Prompt', starter: 'while True: pass', solution: '', test: 'assert True' }],
      })} kernel={client} />)
      if (!worker) throw new Error('kernel did not start')
      const current: FakeWorker = worker
      act(() => {
        current.emit({ type: 'ready', pyodide: '0', numpy: '0', ms: 1 })
      })
      const boot = current.posted.find((message): message is KernelExecMessage => message.type === 'exec' && message.code === '')
      if (!boot) throw new Error('missing boot exec')
      act(() => {
        current.emit({ type: 'done', id: boot.id, ms: 1 })
      })

      const notebookEditor = await screen.findByLabelText('Notebook cell 1 code editor')
      const notebookCell = notebookEditor.closest('.notebook-cell') as HTMLElement
      await user.click(within(notebookCell).getByRole('button', { name: 'Run cell' }))
      expect(within(notebookCell).getByText('[*]')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Check' }))
      expect(screen.getByRole('button', { name: 'Checking…' })).toBeInTheDocument()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })

      expect(screen.queryByText('[*]')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Checking…' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Check' })).toBeEnabled()
    } finally {
      vi.useRealTimers()
    }
  })
})
