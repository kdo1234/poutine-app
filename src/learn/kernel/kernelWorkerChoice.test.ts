import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultKernelWorker, desktopLearnRuntimeMissingMessage } from './kernelClient'

const originalPoutine = window.poutine

afterEach(() => {
  window.poutine = originalPoutine
  vi.unstubAllGlobals()
})

function bridge() {
  return {
    start: vi.fn(async () => ({ ok: true as const })),
    send: vi.fn(),
    stop: vi.fn(async () => undefined),
    onMessage: vi.fn(() => () => undefined),
  }
}

async function missingHelperMessage(platform: string | undefined) {
  vi.stubGlobal('__PLATFORM__', platform)
  const WorkerSpy = vi.fn()
  vi.stubGlobal('Worker', WorkerSpy)
  window.poutine = {} as unknown as typeof window.poutine
  const worker = createDefaultKernelWorker()
  const message = await new Promise<string>((resolve) => {
    worker.onerror = (event) => resolve(event.message)
  })
  return { message, WorkerSpy }
}

describe('createDefaultKernelWorker', () => {
  it('uses the sandbox helper bridge on the desktop even when Worker exists', () => {
    vi.stubGlobal('__PLATFORM__', 'desktop')
    const WorkerSpy = vi.fn()
    vi.stubGlobal('Worker', WorkerSpy)
    const kernel = bridge()
    window.poutine = { learnKernel: kernel } as unknown as typeof window.poutine
    const worker = createDefaultKernelWorker()
    worker.postMessage({ type: 'exec' })
    expect(kernel.start).toHaveBeenCalledOnce()
    expect(WorkerSpy).not.toHaveBeenCalled()
  })

  it('ignores the bridge on a mobile build and starts the Pyodide worker', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const WorkerSpy = vi.fn(function WorkerSpy(this: { postMessage: () => void; terminate: () => void }) {
      this.postMessage = () => undefined
      this.terminate = () => undefined
    })
    vi.stubGlobal('Worker', WorkerSpy)
    const kernel = bridge()
    window.poutine = { learnKernel: kernel } as unknown as typeof window.poutine
    createDefaultKernelWorker()
    expect(kernel.start).not.toHaveBeenCalled()
    expect(WorkerSpy).toHaveBeenCalledOnce()
  })

  it('does not start Pyodide on the desktop when the helper bridge is missing', async () => {
    const { message, WorkerSpy } = await missingHelperMessage('desktop')
    expect(message).toBe(desktopLearnRuntimeMissingMessage())
    expect(WorkerSpy).not.toHaveBeenCalled()
  })

  it('refuses Worker on a non-mobile build when learnKernel is absent', async () => {
    const { message, WorkerSpy } = await missingHelperMessage(undefined)
    expect(message).toBe(desktopLearnRuntimeMissingMessage())
    expect(WorkerSpy).not.toHaveBeenCalled()
  })

  it('tells Windows and Linux to install the Python runtime, and keeps the Mac sandbox sentence on a Mac', () => {
    expect(desktopLearnRuntimeMissingMessage('windows')).toBe('Install the Python runtime in Settings → Components.')
    expect(desktopLearnRuntimeMissingMessage('linux')).toBe('Install the Python runtime in Settings → Components.')
    expect(desktopLearnRuntimeMissingMessage('windows')).not.toMatch(/this Mac/)
    expect(desktopLearnRuntimeMissingMessage('mac')).toMatch(/sandbox helper/)
  })
})
