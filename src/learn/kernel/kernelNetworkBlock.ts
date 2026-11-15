/**
 * Network block for the Learn Pyodide kernel worker (SEC-3).
 *
 * Pack Python is untrusted code: through Pyodide it can reach the worker's
 * JavaScript scope (`js.fetch`, `pyodide.http.pyfetch`, a JsProxy's
 * `constructor`). The worker needs the network only to load the vendored
 * runtime and stage the Learn files. `installKernelNetworkGate` runs before
 * that load, so the fetch and XHR Pyodide closes over already check the gate.
 * After the load, `sealKernelWorkerNetwork` shuts the gate and replaces every
 * network global with a non-configurable stub. Python can still undo the
 * import finder below; the gate is what it reaches.
 *
 * - JS: every global that can open a connection or load a script is deleted
 *   from the worker scope and its prototype chain and replaced with a
 *   non-configurable, non-writable stub that throws. A reference captured
 *   during startup still throws, because it calls the gate. Dynamic
 *   `import()` can't be removed; the worker's CSP (`script-src 'self'`)
 *   refuses remote modules.
 * - Python: `js`, `pyodide_js` and `pyodide.http` can't be imported (a
 *   meta-path finder refuses them, cached modules are dropped).
 */

let kernelNetworkOpen = true

export const kernelBlockedNetworkGlobals = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'WebTransport',
  'importScripts',
  'Worker',
  'SharedWorker',
  'caches',
  'FontFace',
  'fonts',
] as const

function networkDisabled(): never {
  throw new Error('Network access is disabled in the Learn kernel.')
}

function gated<T extends (...args: never[]) => unknown>(fn: T): T {
  // Keep the original prototype so `new XMLHttpRequest()` still has open/send.
  // A plain wrapper's prototype is empty, and Pyodide constructs XHR during load.
  const wrapper = function (this: unknown, ...args: Parameters<T>) {
    if (!kernelNetworkOpen) networkDisabled()
    return fn.apply(this, args)
  }
  // lib types Function.prototype as any. Keep the constructor's own prototype object.
  const inherited = fn.prototype as unknown
  if (typeof inherited === 'object' && inherited !== null) wrapper.prototype = inherited
  return wrapper as T
}

/**
 * Wrap the network globals in place, before Pyodide loads. The wrappers stay
 * configurable so `sealKernelWorkerNetwork` can replace them; anything that
 * captured a wrapper still consults the gate.
 */
export function installKernelNetworkGate(scope: object): void {
  const wrap = (target: object, name: string, value: unknown) => {
    if (typeof value !== 'function') return
    Object.defineProperty(target, name, { value: gated(value as (...args: never[]) => unknown), writable: true, enumerable: false, configurable: true })
  }
  for (const name of kernelBlockedNetworkGlobals) {
    wrap(scope, name, (scope as Record<string, unknown>)[name])
    for (let target: object | null = Object.getPrototypeOf(scope) as object | null; target && target !== Object.prototype; target = Object.getPrototypeOf(target) as object | null) {
      // Only a prototype's own function value: an accessor there (WorkerGlobalScope.caches)
      // throws a TypeError when read off the prototype instead of the worker scope.
      const descriptor = Object.getOwnPropertyDescriptor(target, name)
      if (descriptor && 'value' in descriptor) wrap(target, name, descriptor.value)
    }
  }
  const xhr = (scope as { XMLHttpRequest?: { prototype: { open?: (...args: never[]) => unknown; send?: (...args: never[]) => unknown } } }).XMLHttpRequest
  if (xhr?.prototype) {
    if (typeof xhr.prototype.open === 'function') xhr.prototype.open = gated(xhr.prototype.open)
    if (typeof xhr.prototype.send === 'function') xhr.prototype.send = gated(xhr.prototype.send)
  }
}

/** Shut the gate, then lock the globals. Call once the runtime has finished loading. */
export function sealKernelWorkerNetwork(scope: object): void {
  kernelNetworkOpen = false
  blockKernelWorkerNetwork(scope)
}

export function blockKernelWorkerNetwork(scope: object): void {
  for (const name of kernelBlockedNetworkGlobals) {
    for (let target: object | null = Object.getPrototypeOf(scope) as object | null; target && target !== Object.prototype; target = Object.getPrototypeOf(target) as object | null) {
      if (Object.prototype.hasOwnProperty.call(target, name)) Reflect.deleteProperty(target, name)
    }
    Reflect.deleteProperty(scope, name)
    Object.defineProperty(scope, name, { value: networkDisabled, writable: false, enumerable: false, configurable: false })
  }
}

export const KERNEL_NETWORK_BLOCK_PY = `
def __poutine_block_network_imports__():
    import sys
    blocked = ('js', 'pyodide_js', 'pyodide.http')

    def is_blocked(name):
        return any(name == b or name.startswith(b + '.') for b in blocked)

    class BlockedNetworkImports:
        @staticmethod
        def find_spec(name, path=None, target=None):
            if is_blocked(name):
                raise ImportError(name + ' is not available in the Learn kernel (no network access)', name=name)
            return None

    sys.meta_path.insert(0, BlockedNetworkImports)
    for name in [n for n in sys.modules if is_blocked(n)]:
        del sys.modules[name]
    package = sys.modules.get('pyodide')
    if package is not None and 'http' in vars(package):
        delattr(package, 'http')

__poutine_block_network_imports__()
del __poutine_block_network_imports__
`
