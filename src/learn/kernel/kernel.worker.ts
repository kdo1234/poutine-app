/**
 * Pyodide kernel worker (design doc §4). One instance per app session,
 * started lazily by `kernelClient.ts`. Loads Pyodide + numpy from a vendored,
 * offline base URL (never touches a CDN — see `docs/archive/learn-pyodide-spike.md`),
 * stages the Learn python sources (`lab.py`, `gpt2_reference.py`, and
 * `minitorch/**` when present) plus model and data files into the Pyodide
 * FS, then serves `exec`/`test`/`reset`/`trace` requests, one at a time, against a
 * per-namespace globals dict.
 *
 * Conventions exercises/content can rely on (content-lane contract):
 * - `/learn/python` is on `sys.path`, so any staged module — e.g.
 *   `gpt2_reference.py` — is importable directly: `import gpt2_reference as ref`.
 * - Every fresh namespace starts with `import torch` (+ `torch.nn as nn`,
 *   `torch.nn.functional as F` when the minitorch shim provides them) done,
 *   plus `SNAPSHOT_DIR = "/learn/snapshots"` bound (the precomputed data `lab.snapshot(id)` reads)
 *   (Pyodide-FS paths; see `__NAMESPACE_BOOTSTRAP__` below).
 * - Snapshot data (`packs/ai/content/snapshots/*.json`) lands under
 *   `/learn/snapshots/`, via the manifest `scripts/learn-pack-build.mjs` writes
 *   (the single staging step). No model file is staged: the course ships none.
 *
 * Network: once the runtime and the Learn files are loaded, the worker drops
 * every network-capable global and Python's `js` / `pyodide.http` imports
 * (`kernelNetworkBlock.ts`, SEC-3) before any lesson code runs.
 *
 * Interrupt is out of scope here: the client terminates and replaces the
 * whole worker instead of sending it a message (§4, all platforms).
 */

import type {
  KernelDoneMessage,
  KernelErrorMessage,
  KernelExecMessage,
  KernelFatalMessage,
  KernelReadyMessage, KernelWarningMessage,
  KernelRequest,
  KernelResetDoneMessage,
  KernelResetMessage,
  KernelResultMessage,
  KernelStreamName,
  KernelTestMessage,
  KernelTestErrorInfo,
  KernelTestResultMessage,
  KernelTraceMessage,
  KernelTraceResultMessage,
  TensorInfo,
} from './kernelProtocol'
import { installKernelNetworkGate, KERNEL_NETWORK_BLOCK_PY, sealKernelWorkerNetwork } from './kernelNetworkBlock'
import { boundKernelErrorFields, boundKernelTestError, kernelDisplayDecision, learnKernelMaxStdoutBytes as kernelMaxStdoutBytes, takeKernelText } from './kernelLimits'
import { stageLearnFilesTogether } from './learnFileStage'
import { learnResourceUrl } from './learnResourceUrl'
import { fetchWithTimeout } from '../../domain/fetchTimeout'
import { scalarText } from '../../domain/scalarText'
import { pathParentDir } from '../../domain/vaultPathIdentity'

// Before Pyodide evaluates: the fetch it closes over is this gate.
installKernelNetworkGate(globalThis)

// Minimal structural slice of the Pyodide API this worker uses (Pyodide
// ships no first-party .d.ts alongside the vendored runtime, so this is
// hand-written from the docs/spike rather than `any`).
interface PyProxy {
  toJs(options?: { dict_converter?: (entries: Iterable<[string, unknown]>) => unknown }): unknown
  destroy(): void
}

type PyCallable = (...args: unknown[]) => PyProxy

interface PyodideGlobals {
  get(name: string): PyCallable | undefined
  set(name: string, value: unknown): void
}

interface PyodideFS {
  mkdirTree(path: string): void
  writeFile(path: string, data: Uint8Array): void
  analyzePath(path: string): { exists: boolean }
}

interface PyodideInterface {
  version: string
  globals: PyodideGlobals
  FS: PyodideFS
  runPython(code: string): unknown
  loadPackage(names: string | string[]): Promise<void>
  setStdout(options: { batched?: (text: string) => void }): void
  setStderr(options: { batched?: (text: string) => void }): void
}

interface LoadPyodideModule {
  loadPyodide(options: { indexURL: string }): Promise<PyodideInterface>
}

interface LearnManifest {
  /** Paths relative to `${baseUrl}learn/`, staged at the same relative path under `/learn/` in the Pyodide FS. */
  files: string[]
}

// Bootstrapped once, in Pyodide's main-module globals: the torch shim, and
// the two helpers exec/test dispatch onto per call so the JS side never has
// to compile/format Python itself.
const BOOTSTRAP_PY = `
import sys
import ast
import pkgutil
import traceback

def __install_torch_shim__():
    try:
        import minitorch
    except ImportError:
        return
    sys.modules['torch'] = minitorch
    path = getattr(minitorch, '__path__', None)
    if not path:
        return
    # walk_packages (not iter_modules) so nested subpackages — e.g. a future
    # minitorch.nn.functional — get a matching torch.nn.functional shim too,
    # not just minitorch's direct children.
    for _finder, name, _ispkg in pkgutil.walk_packages(path, prefix='minitorch.'):
        try:
            mod = __import__(name, fromlist=['_'])
        except Exception:
            continue
        sys.modules['torch.' + name[len('minitorch.'):]] = mod

__install_torch_shim__()

# Every fresh namespace starts with torch (+ nn, nn.functional when the
# shim provides them) already imported, plus the Pyodide-FS paths the
# staged content lives under — so exercises can do
# \`import gpt2_reference as ref\` or \`lab.snapshot("attention")\` without setup.
# without extra setup. Each try/except tolerates minitorch (or one of its
# submodules) not being staged yet.
__NAMESPACE_BOOTSTRAP__ = """
SNAPSHOT_DIR = '/learn/snapshots'
try:
    import torch
except ImportError:
    pass
try:
    import lab
except ImportError:
    pass
try:
    import torch.nn as nn
except ImportError:
    pass
try:
    import torch.nn.functional as F
except ImportError:
    pass
"""

def __fresh_namespace__():
    ns = {}
    exec(compile(__NAMESPACE_BOOTSTRAP__, '<bootstrap>', 'exec'), ns)
    return ns

def __trim_traceback__(exc):
    te = traceback.TracebackException.from_exception(exc, capture_locals=False)
    lines = []
    frames = [f for f in te.stack if f.filename in ('<cell>', '<test>')]
    if frames:
        lines.append('Traceback (most recent call last):')
        for f in frames:
            lines.append(f'  File "{f.filename}", line {f.lineno}, in {f.name}')
            if f.line:
                lines.append(f'    {f.line}')
    lines.extend(line.rstrip('\\n') for line in te.format_exception_only())
    return lines

def __run_cell__(ns, code):
    try:
        tree = ast.parse(code, mode='exec')
    except SyntaxError as e:
        return {
            'ok': False,
            'ename': type(e).__name__,
            'evalue': str(e),
            'traceback': __trim_traceback__(e),
            'has_result': False,
            'repr': None,
        }

    body = list(tree.body)
    tail = None
    if body and isinstance(body[-1], ast.Expr):
        tail = body.pop()

    try:
        if body:
            exec(compile(ast.Module(body=body, type_ignores=[]), '<cell>', 'exec'), ns)
        if tail is not None:
            value = eval(compile(ast.Expression(tail.value), '<cell>', 'eval'), ns)
            if value is not None:
                return {'ok': True, 'has_result': True, 'repr': repr(value), 'tensor': __tensor_info__(value)}
        return {'ok': True, 'has_result': False, 'repr': None}
    except BaseException as e:
        return {
            'ok': False,
            'ename': type(e).__name__,
            'evalue': str(e),
            'traceback': __trim_traceback__(e),
            'has_result': False,
            'repr': None,
        }

def __tensor_info__(value):
    # v9 (design §11.3): shape badge + heatmap data for a tensor-valued result.
    try:
        import lab
        return lab.tensor_info(value)
    except Exception:
        return None

def __run_trace__(ns, code, max_steps):
    # v9 (design §11.3): lab.trace_cell does the stepping; this only shapes errors like __run_cell__.
    try:
        import lab
        outcome = lab.trace_cell(ns, code, max_steps=max_steps)
    except SyntaxError as e:
        return {'steps': [], 'truncated': False, 'error': {
            'ename': type(e).__name__, 'evalue': str(e), 'traceback': __trim_traceback__(e)}}
    error = outcome['error']
    return {
        'steps': outcome['steps'],
        'before': outcome['before'],
        'truncated': outcome['truncated'],
        'error': None if error is None else {
            'ename': type(error).__name__, 'evalue': str(error), 'traceback': __trim_traceback__(error)},
    }

def __run_test__(ns, code, tests):
    # An error in the learner's code or in the hidden test comes back structured (ename, evalue,
    # traceback, and which of the two raised it) so the Run tab can explain it in plain English.
    scratch = dict(ns)
    stage = 'code'
    try:
        exec(compile(code, '<cell>', 'exec'), scratch)
        stage = 'test'
        exec(compile(tests, '<test>', 'exec'), scratch)
    except AssertionError as e:
        if str(e):
            return {'passed': False, 'message': str(e)}
        # A bare assert says nothing; name the check that failed instead (PLAN.md §16.1 item 4).
        frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == '<test>']
        line = frames[-1].line.strip() if frames and frames[-1].line else ''
        if not line and frames:
            lines = tests.splitlines()
            lineno = frames[-1].lineno
            line = lines[lineno - 1].strip() if 0 < lineno <= len(lines) else ''
        return {'passed': False, 'message': f'This check failed: {line}' if line else 'Assertion failed.'}
    except BaseException as e:
        return {'passed': False, 'message': f'{type(e).__name__}: {e}', 'error': {
            'ename': type(e).__name__, 'evalue': str(e), 'traceback': __trim_traceback__(e), 'stage': stage}}
    return {'passed': True, 'message': None}
`

let pyodide: PyodideInterface | null = null
const namespaces = new Map<string, PyProxy>()
let currentExecId: string | null = null

// Serializes every request: Pyodide is single-threaded and stdout/stderr
// redirection is global, not per-call, so two `exec`s must never overlap
// even if the client (a bug, or a future caller) fires them without
// awaiting the first `done`.
let queue: Promise<void> = Promise.resolve()

const stdoutCap = { bytes: 0, capped: false }
let outputFatalSent = false

function terminateKernelWorker(): void {
  const closeWorker = (globalThis as { close?: () => void }).close
  if (typeof closeWorker === 'function') closeWorker()
}

function fatalOutputLimit(): void {
  stdoutCap.capped = true
  if (outputFatalSent) return
  outputFatalSent = true
  post({ type: 'fatal', message: 'The Learn kernel exceeded the output limit.' })
  terminateKernelWorker()
}

function finishBounded(): void {
  if (stdoutCap.capped) fatalOutputLimit()
}

/** Truncates `text` to the remaining output budget. Empty when nothing more may be posted. */
function takeBounded(text: string): { text: string; include: boolean } {
  return takeKernelText(stdoutCap, text)
}

function postBoundedError(id: string, ename: string, evalue: string, traceback: readonly string[]): void {
  if (stdoutCap.capped) {
    finishBounded()
    return
  }
  const bounded = boundKernelErrorFields(stdoutCap, { ename, evalue, traceback })
  if (stdoutCap.capped) finishBounded()
  if (!bounded) return
  post({ type: 'error', id, ename: bounded.ename, evalue: bounded.evalue, traceback: bounded.traceback })
}

function postBoundedTest(id: string, passed: boolean, message: string | undefined, error: KernelTestErrorInfo | undefined, ms: number): void {
  if (stdoutCap.capped) {
    finishBounded()
    return
  }
  const boundedMessage = message === undefined ? undefined : takeBounded(message)
  let boundedError: KernelTestErrorInfo | undefined
  if (error && !stdoutCap.capped) {
    boundedError = boundKernelTestError(stdoutCap, error)
  }
  if (stdoutCap.capped) finishBounded()
  post({
    type: 'test-result',
    id,
    passed,
    ...(boundedMessage?.include ? { message: boundedMessage.text } : {}),
    ...(boundedError ? { error: boundedError } : {}),
    ms,
  })
}

function emitCappedStdout(id: string, text: string): void {
  if (stdoutCap.capped) return
  const size = new TextEncoder().encode(text).byteLength
  if (stdoutCap.bytes + size > kernelMaxStdoutBytes) {
    fatalOutputLimit()
    return
  }
  stdoutCap.bytes += size
  post({ type: 'stream', id, name: 'stdout', text })
}

function post(message: KernelWarningMessage | KernelReadyMessage | KernelFatalMessage | KernelDoneMessage | KernelErrorMessage | KernelResultMessage | KernelTestResultMessage | KernelResetDoneMessage | KernelTraceResultMessage | { type: 'stream'; id: string; name: KernelStreamName; text: string } | { type: 'display'; id: string; viz: unknown }): void {
  postMessage(message)
}

function toJsPlain(proxy: PyProxy): Record<string, unknown> {
  const value = proxy.toJs({ dict_converter: Object.fromEntries })
  proxy.destroy()
  return value as Record<string, unknown>
}

function pyodideBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return `${normalized}pyodide/`
}

function learnBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return `${normalized}learn/`
}

async function loadPyodideRuntime(baseUrl: string): Promise<PyodideInterface> {
  const indexURL = pyodideBaseUrl(baseUrl)
  // Fully dynamic specifier resolved at runtime against the vendored,
  // offline copy — never a CDN. `@vite-ignore` keeps Vite from trying (and
  // failing) to statically analyze/bundle it; see docs/archive/learn-pyodide-spike.md.
  const mod = (await import(/* @vite-ignore */ `${indexURL}pyodide.mjs`)) as LoadPyodideModule
  return mod.loadPyodide({ indexURL })
}

function mkdirForFile(fs: PyodideFS, filePath: string): void {
  const dir = pathParentDir(filePath)
  if (dir) fs.mkdirTree(dir)
}

async function stageLearnFiles(pyo: PyodideInterface, baseUrl: string): Promise<void> {
  const base = learnBaseUrl(baseUrl)
  const pageHref = self.location.href
  const manifestUrl = learnResourceUrl(base, 'manifest.json', pageHref)
  let manifest: LearnManifest
  try {
    const res = await fetchWithTimeout(fetch, manifestUrl)
    if (!res.ok) throw new Error(`manifest fetch failed: ${res.status}`)
    manifest = (await res.json()) as LearnManifest
  } catch (err) {
    throw new Error(`Learn python manifest unavailable at ${manifestUrl.href}: ${String(err)}`, { cause: err })
  }

  pyo.FS.mkdirTree('/learn')

  // Fetch together, then write in manifest order. The network seal runs only after this returns.
  const skipped = await stageLearnFilesTogether(manifest.files, async (relPath) => {
    const res = await fetchWithTimeout(fetch, learnResourceUrl(base, relPath, pageHref))
    if (!res.ok) return { skip: `HTTP ${res.status}` }
    return { bytes: new Uint8Array(await res.arrayBuffer()) }
  }, (relPath, bytes) => {
    const destPath = `/learn/${relPath}`
    mkdirForFile(pyo.FS, destPath)
    pyo.FS.writeFile(destPath, bytes)
  })
  for (const item of skipped) {
    post({ type: 'warning', message: `[learn kernel] skipping ${item.relPath}: ${item.skip}` })
  }
}

function onLabDisplay(pyDict: PyProxy): void {
  const viz = toJsPlain(pyDict)
  const decision = kernelDisplayDecision(stdoutCap, viz)
  if (decision === 'exhausted') finishBounded()
  if (decision !== 'post') return
  post({ type: 'display', id: currentExecId ?? '', viz })
}

async function handleInit(baseUrl: string): Promise<void> {
  const t0 = performance.now()
  const pyo = await loadPyodideRuntime(baseUrl)
  await pyo.loadPackage('numpy')
  await stageLearnFiles(pyo, baseUrl)

  pyo.runPython("import sys; sys.path.insert(0, '/learn/python')")
  pyo.runPython(BOOTSTRAP_PY)
  pyo.globals.set('__on_display__', onLabDisplay)
  try {
    pyo.runPython('import lab; lab.set_emit(__on_display__)')
  } catch (err) {
    // lab.py is expected to always be staged; surface but don't hard-fail
    // the whole kernel over a display hookup problem.
    post({ type: 'warning', message: `[learn kernel] could not install lab display hook: ${String(err)}` })
  }

  const numpyVersion = String(pyo.runPython('import numpy; numpy.__version__'))
  // Everything the kernel loads is loaded: from here on pack code gets no network (SEC-3).
  pyo.runPython(KERNEL_NETWORK_BLOCK_PY)
  sealKernelWorkerNetwork(self)
  pyodide = pyo

  post({ type: 'ready', pyodide: pyo.version, numpy: numpyVersion, ms: performance.now() - t0 })
}

function getOrCreateNamespace(pyo: PyodideInterface, ns: string): PyProxy {
  const existing = namespaces.get(ns)
  if (existing) return existing
  const fresh = pyo.globals.get('__fresh_namespace__')
  if (!fresh) throw new Error('kernel bootstrap missing (__fresh_namespace__)')
  const created = fresh()
  namespaces.set(ns, created)
  return created
}

function handleExec(pyo: PyodideInterface, msg: KernelExecMessage): void {
  const { id, ns, code } = msg
  currentExecId = id
  const t0 = performance.now()

  pyo.setStdout({ batched: (text) => emitCappedStdout(id, text) })
  pyo.setStderr({ batched: (text) => post({ type: 'stream', id, name: 'stderr', text }) })

  try {
    const nsDict = getOrCreateNamespace(pyo, ns)
    const runCell = pyo.globals.get('__run_cell__')
    if (!runCell) throw new Error('kernel bootstrap missing (__run_cell__)')
    const outcome = toJsPlain(runCell(nsDict, code))

    if (outcome.ok) {
      if (outcome.has_result && !stdoutCap.capped) {
        const repr = takeBounded(String(outcome.repr))
        if (stdoutCap.capped) finishBounded()
        if (repr.include) {
          const tensor = outcome.tensor as TensorInfo | undefined
          post({ type: 'result', id, repr: repr.text, ...(tensor ? { tensor } : {}) })
        }
      }
    } else {
      postBoundedError(id, String(outcome.ename), String(outcome.evalue), (outcome.traceback as string[] | undefined) ?? [])
    }
  } catch (err) {
    postBoundedError(id, 'KernelError', String(err), [])
  } finally {
    currentExecId = null
    post({ type: 'done', id, ms: performance.now() - t0 })
  }
}

function handleTest(pyo: PyodideInterface, msg: KernelTestMessage): void {
  const { id, ns, code, tests } = msg
  const t0 = performance.now()
  try {
    const nsDict = getOrCreateNamespace(pyo, ns)
    const runTest = pyo.globals.get('__run_test__')
    if (!runTest) throw new Error('kernel bootstrap missing (__run_test__)')
    const outcome = toJsPlain(runTest(nsDict, code, tests))
    const error = outcome.error as KernelTestErrorInfo | undefined
    postBoundedTest(
      id,
      Boolean(outcome.passed),
      outcome.message == null ? undefined : scalarText(outcome.message),
      error,
      performance.now() - t0,
    )
  } catch (err) {
    postBoundedTest(id, false, String(err), undefined, performance.now() - t0)
  }
}

function handleTrace(pyo: PyodideInterface, msg: KernelTraceMessage): void {
  const { id, ns, code, maxSteps } = msg
  currentExecId = id
  pyo.setStdout({ batched: (text) => emitCappedStdout(id, text) })
  pyo.setStderr({ batched: (text) => post({ type: 'stream', id, name: 'stderr', text }) })
  try {
    const nsDict = getOrCreateNamespace(pyo, ns)
    const runTrace = pyo.globals.get('__run_trace__')
    if (!runTrace) throw new Error('kernel bootstrap missing (__run_trace__)')
    const outcome = toJsPlain(runTrace(nsDict, code, maxSteps))
    const error = outcome.error as { ename: string; evalue: string; traceback: string[] } | undefined
    if (error) postBoundedError(id, String(error.ename), String(error.evalue), error.traceback ?? [])
    if (!stdoutCap.capped) {
      post({
        type: 'trace-result',
        id,
        steps: (outcome.steps as KernelTraceResultMessage['steps'] | undefined) ?? [],
        before: (outcome.before as KernelTraceResultMessage['before'] | undefined) ?? {},
        truncated: Boolean(outcome.truncated),
      })
    }
  } catch (err) {
    postBoundedError(id, 'KernelError', String(err), [])
    if (!stdoutCap.capped) post({ type: 'trace-result', id, steps: [], truncated: false })
  } finally {
    currentExecId = null
  }
}

function handleReset(msg: KernelResetMessage): void {
  const existing = namespaces.get(msg.ns)
  existing?.destroy()
  namespaces.delete(msg.ns)
  post({ type: 'reset-done', ns: msg.ns })
}

async function dispatch(msg: KernelRequest): Promise<void> {
  if (msg.type === 'init') {
    await handleInit(msg.baseUrl)
    return
  }
  if (!pyodide) {
    // Shouldn't happen: kernelClient queues everything until 'ready'.
    if (msg.type === 'exec') {
      postBoundedError(msg.id, 'KernelError', 'Kernel not initialized', [])
      post({ type: 'done', id: msg.id, ms: 0 })
    } else if (msg.type === 'test') {
      postBoundedTest(msg.id, false, 'Kernel not initialized', undefined, 0)
    } else if (msg.type === 'reset') {
      post({ type: 'reset-done', ns: msg.ns })
    } else if (msg.type === 'trace') {
      postBoundedError(msg.id, 'KernelError', 'Kernel not initialized', [])
      if (!stdoutCap.capped) post({ type: 'trace-result', id: msg.id, steps: [], truncated: false })
    }
    return
  }
  if (msg.type === 'exec') {
    handleExec(pyodide, msg)
  } else if (msg.type === 'test') {
    handleTest(pyodide, msg)
  } else if (msg.type === 'reset') {
    handleReset(msg)
  } else if (msg.type === 'trace') {
    handleTrace(pyodide, msg)
  }
}

self.onmessage = (event: MessageEvent<KernelRequest>) => {
  queue = (async () => {
    await queue
    return dispatch(event.data).catch((err) => {
      if (event.data.type === 'init') {
        post({ type: 'fatal', message: String(err) })
      }
    })
  })()
}
