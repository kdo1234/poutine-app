// Slice S11 kernel integration smoke test — exercises the REAL
// `KernelClient` + `kernel.worker.ts` (not the S1 spike's ad-hoc worker.js),
// built by Vite exactly the way the app will bundle it
// (`new Worker(new URL('./kernel.worker.ts', import.meta.url), { type: 'module' })`,
// see `createDefaultKernelWorker` in `src/learn/kernel/kernelClient.ts`).
//
// Run via `spikes/learn-pyodide/electron-kernel-smoke.cjs` (file://) or by
// serving `dist-kernel-smoke/` over plain http (dev-mode proxy). Reports:
//   - cold init + first exec time (numpy import + result repr)
//   - a lab.show() display message
//   - interrupt (terminate+restart) of an infinite loop, and the time to a
//     working exec again afterward
import { KernelClient, createDefaultKernelWorker } from '../../src/learn/kernel/kernelClient'

function report(results: Record<string, unknown>): void {
  const text = JSON.stringify(results, null, 2)
  const el = document.getElementById('results')
  if (el) el.textContent = text
  console.log(`KERNEL_SMOKE_RESULT ${JSON.stringify(results)}`)
}

async function main(): Promise<void> {
  const results: Record<string, unknown> = {}
  const baseUrl = new URL('.', location.href).href
  const client = new KernelClient({ createWorker: createDefaultKernelWorker, baseUrl })

  const t0 = performance.now()
  const numpyExec = await client.exec('smoke', 'import numpy as np\nnp.ones(3)')
  results.coldInitPlusFirstExecMs = performance.now() - t0
  results.numpyExec = numpyExec

  const displays: unknown[] = []
  const labShowExec = await client.exec(
    'smoke',
    'import lab\nimport numpy as np\nlab.show(np.arange(4).reshape(2, 2), name="w")',
    { onDisplay: (viz) => displays.push(viz) },
  )
  results.labShowExec = labShowExec
  results.labShowDisplays = displays

  const infinitePromise = client.exec('smoke', 'while True:\n    pass').catch((err: unknown) => ({ caught: String(err) }))
  await new Promise((resolve) => setTimeout(resolve, 300))

  let restartedEventFired = false
  const unsubscribe = client.onRestart(() => {
    restartedEventFired = true
  })
  const restartStart = performance.now()
  client.interrupt()
  results.infiniteLoopResult = await infinitePromise
  results.restartedEventFiredSynchronously = restartedEventFired
  unsubscribe()

  const afterRestartExec = await client.exec('smoke', '1 + 1')
  results.terminateRestartToWorkingExecMs = performance.now() - restartStart
  results.afterRestartExec = afterRestartExec

  report(results)
}

main().catch((err: unknown) => report({ error: String(err instanceof Error ? err.stack : err) }))
