// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { sandboxMaxOutputBytes } from '../../../electron/sandboxBroker'
import { KernelClient, LEARN_KERNEL_CELL_TIMEOUT_MS, LEARN_KERNEL_READY_TIMEOUT_MS, createSandboxKernelWorker, getKernelClient, kernelWorkerBootstrapSource, learnKernelMaxStdoutBytes, resetKernelClientSingleton, type WorkerLike } from './kernelClient'
import type { KernelRequest, KernelResponse } from './kernelProtocol'
import type { VizSpec } from '../viz/spec'
import { at } from '../../test/at';

class FakeWorker implements WorkerLike {
  posted: KernelRequest[] = []
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  terminated = false

  postMessage(message: unknown): void {
    this.posted.push(message as KernelRequest)
  }

  terminate(): void {
    this.terminated = true
  }

  emit(data: KernelResponse): void {
    this.onmessage?.({ data } as MessageEvent)
  }

  crash(message: string): void {
    this.onerror?.({ message } as ErrorEvent)
  }
}

function makeHarness(options: { defaultTimeoutMs?: number; readyTimeoutMs?: number; maxStdoutBytes?: number } = {}) {
  const workers: FakeWorker[] = []
  const createWorker = () => {
    const worker = new FakeWorker()
    workers.push(worker)
    return worker
  }
  const client = new KernelClient({ createWorker, baseUrl: '/base/', ...options })
  return { client, workers, current: () => at(workers, workers.length - 1) }
}

function markReady(worker: FakeWorker): void {
  worker.emit({ type: 'ready', pyodide: '0.99.0', numpy: '2.4.6', ms: 12 })
}

describe('KernelClient', () => {
  it('does not create a worker until the first call', () => {
    const { workers } = makeHarness()
    expect(workers).toHaveLength(0)
  })

  it('sends init with the resolved baseUrl lazily, once, on the first exec', () => {
    const { client, current } = makeHarness()
    void client.exec('ns1', '1 + 1')
    expect(current().posted).toEqual([{ type: 'init', baseUrl: '/base/' }])
  })

  it('resolves a baseUrl function lazily rather than eagerly at construction', () => {
    const workers: FakeWorker[] = []
    const createWorker = () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    }
    const baseUrl = vi.fn(() => '/computed/')
    const client = new KernelClient({ createWorker, baseUrl })
    expect(baseUrl).not.toHaveBeenCalled()
    void client.exec('ns1', '1')
    expect(baseUrl).toHaveBeenCalledTimes(1)
    expect(at(workers, 0).posted[0]).toEqual({ type: 'init', baseUrl: '/computed/' })
  })

  it('queues exec/test requests until ready, then flushes them in order', () => {
    const { client, current } = makeHarness()
    void client.exec('ns1', 'a')
    void client.test('ns1', 'b', 'assert True')
    const worker = current()
    // Only the init message has gone out so far — exec/test are queued.
    expect(worker.posted).toEqual([{ type: 'init', baseUrl: '/base/' }])

    markReady(worker)

    expect(worker.posted).toHaveLength(3)
    expect(worker.posted[1]).toMatchObject({ type: 'exec', ns: 'ns1', code: 'a' })
    expect(worker.posted[2]).toMatchObject({ type: 'test', ns: 'ns1', code: 'b', tests: 'assert True' })
  })

  it('sends immediately once already ready', () => {
    const { client, current } = makeHarness()
    void client.exec('ns1', 'warm up')
    markReady(current())
    void client.exec('ns1', '2 + 2')
    expect(current().posted.at(-1)).toMatchObject({ type: 'exec', code: '2 + 2' })
  })

  it('resolves exec with the result repr on done', async () => {
    const { client, current } = makeHarness()
    const promise = client.exec('ns1', '1 + 1')
    const worker = current()
    markReady(worker)
    const id = (worker.posted[1] as { id: string }).id
    worker.emit({ type: 'result', id, repr: '2' })
    worker.emit({ type: 'done', id, ms: 5 })

    await expect(promise).resolves.toEqual({ ok: true, repr: '2', ms: 5 })
  })

  it('resolves exec with ok:false on a Python error, without rejecting', async () => {
    const { client, current } = makeHarness()
    const promise = client.exec('ns1', '1 / 0')
    const worker = current()
    markReady(worker)
    const id = (worker.posted[1] as { id: string }).id
    worker.emit({ type: 'error', id, ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: ['...'] })
    worker.emit({ type: 'done', id, ms: 3 })

    await expect(promise).resolves.toEqual({
      ok: false,
      ename: 'ZeroDivisionError',
      evalue: 'division by zero',
      traceback: ['...'],
      ms: 3,
    })
  })

  it('routes stream and display messages to the callbacks for the matching id', () => {
    const { client, current } = makeHarness()
    const onStream = vi.fn()
    const onDisplay = vi.fn()
    void client.exec('ns1', 'print(1); lab.plot([1])', { onStream, onDisplay })
    const worker = current()
    markReady(worker)
    const id = (worker.posted[1] as { id: string }).id

    worker.emit({ type: 'stream', id, name: 'stdout', text: '1\n' })
    const viz: VizSpec = { primitive: 'line', params: { series: [{ label: 'y', x: [0], y: [1] }] } }
    worker.emit({ type: 'display', id, viz })
    worker.emit({ type: 'done', id, ms: 1 })

    expect(onStream).toHaveBeenCalledWith('stdout', '1\n')
    expect(onDisplay).toHaveBeenCalledWith(viz)
  })

  it('uses the Mac host stdout cap', () => {
    expect(learnKernelMaxStdoutBytes).toBe(sandboxMaxOutputBytes)
    expect(learnKernelMaxStdoutBytes).toBe(64 * 1024 * 1024)
  })

  it('rejects an exec that emits more stdout than the cap, bounds the cell output, and terminates the worker', async () => {
    const cap = 8
    const { client, workers, current } = makeHarness({ maxStdoutBytes: cap })
    const chunks: string[] = []
    const promise = client.exec('ns1', 'while True: print("x")', {
      onStream: (_name, text) => { chunks.push(text) },
    })
    const worker = current()
    markReady(worker)
    const id = (worker.posted[1] as { id: string }).id
    worker.emit({ type: 'stream', id, name: 'stdout', text: '01234567' })
    worker.emit({ type: 'stream', id, name: 'stdout', text: '89' })
    await expect(promise).rejects.toThrow(/output limit/)
    const output = chunks.join('')
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(cap)
    expect(output).toBe('01234567')
    expect(workers).toHaveLength(1)
    expect(worker.terminated).toBe(true)
  })

  it('resolves test() with passed/message/ms', async () => {
    const { client, current } = makeHarness()
    const promise = client.test('ns1', 'x = 1', 'assert x == 2')
    const worker = current()
    markReady(worker)
    const id = (worker.posted[1] as { id: string }).id
    worker.emit({ type: 'test-result', id, passed: false, message: 'Assertion failed.', ms: 2 })

    await expect(promise).resolves.toEqual({ passed: false, message: 'Assertion failed.', ms: 2 })
  })

  it('resolves reset() on reset-done', async () => {
    const { client, current } = makeHarness()
    const promise = client.reset('ns1')
    const worker = current()
    markReady(worker)
    worker.emit({ type: 'reset-done', ns: 'ns1' })
    await expect(promise).resolves.toBeUndefined()
  })

  it('interrupt() terminates the worker, rejects pending calls, and fires restart listeners', async () => {
    const { client, current } = makeHarness()
    const restarted = vi.fn()
    client.onRestart(restarted)

    const promise = client.exec('ns1', 'while True: pass')
    const worker = current()
    markReady(worker)

    client.interrupt()

    await expect(promise).rejects.toThrow('interrupted')
    expect(worker.terminated).toBe(true)
    expect(restarted).toHaveBeenCalledTimes(1)
  })

  it('interrupt() eagerly respawns a new worker (sends a fresh init)', () => {
    const { client, workers, current } = makeHarness()
    client.exec('ns1', 'x').catch(() => undefined)
    markReady(current())

    client.interrupt()

    expect(workers).toHaveLength(2)
    expect(at(workers, 1).posted).toEqual([{ type: 'init', baseUrl: '/base/' }])
  })

  it('an exec timeout triggers an automatic interrupt and rejects', async () => {
    vi.useFakeTimers()
    try {
      const { client, current } = makeHarness()
      const promise = client.exec('ns1', 'while True: pass', {}, { timeoutMs: 1000 })
      markReady(current())

      vi.advanceTimersByTime(1000)

      await expect(promise).rejects.toThrow()
      expect(current().terminated).toBe(false) // current() now returns the respawned worker
    } finally {
      vi.useRealTimers()
    }
  })

  it('a defaultTimeoutMs from the constructor applies when no per-call timeout is given', async () => {
    vi.useFakeTimers()
    try {
      const { client, current } = makeHarness({ defaultTimeoutMs: 500 })
      const promise = client.exec('ns1', 'while True: pass')
      markReady(current())
      vi.advanceTimersByTime(500)
      await expect(promise).rejects.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a worker crash (onerror) rejects pending calls', async () => {
    const { client, current } = makeHarness()
    const promise = client.exec('ns1', 'x')
    const worker = current()
    markReady(worker)
    worker.crash('boom')
    await expect(promise).rejects.toThrow('boom')
  })

  it('getKernelClient returns a singleton until reset', () => {
    resetKernelClientSingleton()
    const a = getKernelClient('/base/')
    const b = getKernelClient('/base/')
    expect(a).toBe(b)
    resetKernelClientSingleton()
    const c = getKernelClient('/base/')
    expect(c).not.toBe(a)
    resetKernelClientSingleton()
  })

  it('keeps a several-minute cell deadline and a shorter ready handshake', () => {
    expect(LEARN_KERNEL_CELL_TIMEOUT_MS).toBeGreaterThanOrEqual(3 * 60 * 1000)
    expect(LEARN_KERNEL_READY_TIMEOUT_MS).toBeGreaterThan(0)
    expect(LEARN_KERNEL_READY_TIMEOUT_MS).toBeLessThan(LEARN_KERNEL_CELL_TIMEOUT_MS)
  })

  it('getKernelClient rejects a hung exec, test, and trace without a per-call timeout', async () => {
    vi.useFakeTimers()
    try {
      resetKernelClientSingleton()
      const workers: FakeWorker[] = []
      const client = getKernelClient('/base/', {
        defaultTimeoutMs: 40,
        readyTimeoutMs: 60_000,
        createWorker: () => {
          const worker = new FakeWorker()
          workers.push(worker)
          return worker
        },
      })
      const execPromise = client.exec('ns1', 'while True: pass')
      const testPromise = client.test('ns1', 'x = 1', 'assert True')
      const tracePromise = client.trace('ns1', 'x = 1')
      const execRejected = expect(execPromise).rejects.toThrow(/interrupted/)
      const testRejected = expect(testPromise).rejects.toThrow(/interrupted/)
      const traceRejected = expect(tracePromise).rejects.toThrow(/interrupted/)
      markReady(workers[0]!)
      await vi.advanceTimersByTimeAsync(40)
      await execRejected
      await testRejected
      await traceRejected
    } finally {
      resetKernelClientSingleton()
      vi.useRealTimers()
    }
  })

  it('rejects a hung start when the ready handshake times out, without restarting', async () => {
    vi.useFakeTimers()
    try {
      const { client, workers } = makeHarness({ defaultTimeoutMs: 60_000, readyTimeoutMs: 25 })
      const promise = client.exec('ns', '1')
      const rejected = expect(promise).rejects.toThrow(/did not become ready/)
      await vi.advanceTimersByTimeAsync(25)
      await rejected
      expect(client.getStatus()).toBe('idle')
      expect(client.getFailure()).toMatch(/did not become ready/)
      expect(workers).toHaveLength(1)
      expect(workers[0]?.terminated).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('carries a tensor summary from the result message into the exec result (v9 §11.3)', async () => {
    const { client, current } = makeHarness()
    const promise = client.exec('ns1', 'x')
    markReady(current())
    const tensor = { shape: [2, 3], dtype: 'torch.float32', preview: [[1, 2, 3], [4, 5, 6]] }
    current().emit({ type: 'result', id: 'exec-1', repr: 'tensor(...)', tensor })
    current().emit({ type: 'done', id: 'exec-1', ms: 1 })
    await expect(promise).resolves.toEqual({ ok: true, repr: 'tensor(...)', tensor, ms: 1 })
  })

  describe('trace (v9 §11.3)', () => {
    it('sends a trace message with maxSteps (default 300) and resolves on trace-result', async () => {
      const { client, current } = makeHarness()
      const promise = client.trace('ns1', 'a = 1')
      markReady(current())
      expect(current().posted[1]).toEqual({ type: 'trace', id: 'trace-1', ns: 'ns1', code: 'a = 1', maxSteps: 300 })
      const steps = [{ line: 1, locals: { a: { repr: '1', kind: 'number' as const } } }]
      current().emit({ type: 'trace-result', id: 'trace-1', steps, truncated: false })
      await expect(promise).resolves.toEqual({ steps, truncated: false })
    })

    it('passes a custom maxSteps, streams output, and resolves a Python error into the result', async () => {
      const { client, current } = makeHarness()
      const onStream = vi.fn()
      const promise = client.trace('ns1', 'print(1)\n1/0', { maxSteps: 5, onStream })
      markReady(current())
      expect(current().posted[1]).toMatchObject({ type: 'trace', maxSteps: 5 })
      current().emit({ type: 'stream', id: 'trace-1', name: 'stdout', text: '1\n' })
      current().emit({ type: 'error', id: 'trace-1', ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: [] })
      current().emit({ type: 'trace-result', id: 'trace-1', steps: [], truncated: true })
      expect(onStream).toHaveBeenCalledWith('stdout', '1\n')
      await expect(promise).resolves.toEqual({
        steps: [],
        truncated: true,
        error: { ename: 'ZeroDivisionError', evalue: 'division by zero', traceback: [] },
      })
    })

    it('rejects an in-flight trace on interrupt', async () => {
      const { client, current } = makeHarness()
      const promise = client.trace('ns1', 'while True: pass')
      markReady(current())
      client.interrupt()
      await expect(promise).rejects.toThrow(/interrupted/)
    })
  })

  describe('warmUp (PLAN §14.3 S8)', () => {
    it('starts the worker and runs a throwaway cell in its own namespace, once', () => {
      const { client, workers, current } = makeHarness()
      client.warmUp()
      client.warmUp()
      expect(workers).toHaveLength(1)
      expect(client.getStatus()).toBe('starting')
      markReady(current())
      expect(current().posted).toEqual([
        { type: 'init', baseUrl: '/base/' },
        { type: 'exec', id: 'exec-1', ns: '__warmup__', code: 'import torch' },
      ])
      expect(client.getStatus()).toBe('ready')
    })

    it('does nothing when the worker is already running', () => {
      const { client, current } = makeHarness()
      void client.exec('ns1', '1')
      client.warmUp()
      markReady(current())
      expect(current().posted.filter((m) => m.type === 'exec')).toHaveLength(1)
    })

    it('never throws when no worker can be created (e.g. no Worker in this environment)', () => {
      const client = new KernelClient({
        createWorker: () => {
          throw new ReferenceError('Worker is not defined')
        },
        baseUrl: '/base/',
      })
      expect(() => client.warmUp()).not.toThrow()
      expect(client.getStatus()).toBe('idle')
    })
  })
})

describe('iOS kernel worker bootstrap (SEC-3)', () => {
  it('only imports the bundled worker, so the blob: worker inherits the renderer CSP and loads nothing else', () => {
    const source = kernelWorkerBootstrapSource('capacitor://localhost/assets/kernel.worker-abc.js')
    expect(source).toBe('import "capacitor://localhost/assets/kernel.worker-abc.js";\n')
    // A hostile URL can't break out of the string literal.
    expect(kernelWorkerBootstrapSource('capacitor://localhost/a";fetch("x')).toBe('import "capacitor://localhost/a\\";fetch(\\"x";\n')
  })
})

describe('macOS sandbox kernel bridge (SEC-3)', () => {
  it('holds requests until the helper process is up, then forwards replies', async () => {
    const sent: unknown[] = []
    let deliver: (message: unknown) => void = () => { throw new Error('The bridge did not subscribe.') }
    let resolveStart: (value: { ok: true }) => void = () => {}
    const stop = vi.fn(async () => ({ ok: true as const }))
    const worker = createSandboxKernelWorker({
      start: () => new Promise((resolve) => { resolveStart = resolve }),
      send: (message) => sent.push(message),
      stop,
      onMessage: (callback) => { deliver = callback; return () => {} },
    })
    const received: unknown[] = []
    worker.onmessage = (event) => received.push(event.data)
    worker.postMessage({ type: 'init', baseUrl: '/' })
    expect(sent).toEqual([])
    resolveStart({ ok: true })
    await Promise.resolve()
    expect(sent).toEqual([{ type: 'init', baseUrl: '/' }])
    deliver({ type: 'ready', pyodide: 'cpython-3', numpy: '2', ms: 1 })
    expect(received).toEqual([{ type: 'ready', pyodide: 'cpython-3', numpy: '2', ms: 1 }])
    worker.terminate()
    expect(stop).toHaveBeenCalled()
  })

  it('keeps a refused start on the client and rejects the exec with that message', async () => {
    const client = new KernelClient({
      createWorker: () => createSandboxKernelWorker({
        start: async () => { throw new Error('The sandbox helper is missing.') },
        send: () => {},
        stop: async () => ({ ok: true }),
        onMessage: () => () => {},
      }),
      baseUrl: '/',
    })
    const exec = client.exec('ns', '1')
    await expect(exec).rejects.toThrow('The sandbox helper is missing.')
    expect(client.getStatus()).toBe('idle')
    expect(client.getFailure()).toBe('The sandbox helper is missing.')
  })
})
