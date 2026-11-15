// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { skipTestIfMissing } from '../../test/skipPolicy'
import { blockKernelWorkerNetwork, installKernelNetworkGate, kernelBlockedNetworkGlobals, KERNEL_NETWORK_BLOCK_PY, sealKernelWorkerNetwork } from './kernelNetworkBlock'

describe('Learn kernel network block (SEC-3)', () => {
  function workerLikeScope() {
    // Chromium puts some WindowOrWorkerGlobalScope members on the global, some on its prototype.
    const proto: Record<string, unknown> = { XMLHttpRequest: class {}, WebSocket: class {} }
    const scope = Object.create(proto) as Record<string, unknown>
    for (const name of ['fetch', 'EventSource', 'importScripts', 'Worker', 'caches', 'postMessage']) scope[name] = () => 'real'
    return { scope, proto }
  }

  it('replaces every network-capable worker global with a locked, throwing stub', () => {
    const { scope, proto } = workerLikeScope()
    blockKernelWorkerNetwork(scope)
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'caches']) {
      expect(kernelBlockedNetworkGlobals, name).toContain(name)
      const stub = scope[name] as () => unknown
      expect(() => stub(), name).toThrow(/network access is disabled/iu)
      expect(Object.getOwnPropertyDescriptor(scope, name), name).toMatchObject({ configurable: false, writable: false })
      expect(Object.prototype.hasOwnProperty.call(proto, name), name).toBe(false)
    }
    // The kernel's own channel back to the app stays.
    expect((scope.postMessage as () => unknown)()).toBe('real')
  })

  it('opens the gate on a WebKit worker, whose prototype accessors throw when read off the prototype', () => {
    // WebKit's WorkerGlobalScope.prototype.caches is a getter that only works on the worker scope.
    const proto: Record<string, unknown> = {}
    const scope = Object.create(proto) as Record<string, unknown>
    Object.defineProperty(proto, 'caches', {
      configurable: true,
      get(this: unknown) {
        if (this !== scope) throw new TypeError('The WorkerGlobalScope.caches getter can only be used on instances of WorkerGlobalScope')
        return {}
      },
    })
    scope.fetch = () => 'real'
    expect(() => installKernelNetworkGate(scope)).not.toThrow()
    expect((scope.fetch as () => unknown)()).toBe('real')
    blockKernelWorkerNetwork(scope)
    expect(() => (scope.caches as () => unknown)()).toThrow(/network access is disabled/iu)
  })

  it('a fetch captured before the seal still throws after Python could undo the import block (SEC-3)', () => {
    const { scope } = workerLikeScope()
    const xhr = function XMLHttpRequest() { /* the real constructor leaves open/send on the prototype */ }
    xhr.prototype = { open() { return 'opened' }, send() { return 'sent' } }
    scope.XMLHttpRequest = xhr
    installKernelNetworkGate(scope)
    const captured = scope.fetch as () => unknown
    const CapturedXhr = scope.XMLHttpRequest as new () => { open: () => unknown; send: () => unknown }
    // Built while the gate is open, the way Pyodide captures fetch and XHR during load.
    const client = new CapturedXhr()
    sealKernelWorkerNetwork(scope)
    expect(() => captured()).toThrow(/network access is disabled/iu)
    expect(() => client.open()).toThrow(/network access is disabled/iu)
    expect(() => client.send()).toThrow(/network access is disabled/iu)
    expect(() => new CapturedXhr()).toThrow(/network access is disabled/iu)
    expect(() => (scope.fetch as () => unknown)()).toThrow(/network access is disabled/iu)
  })

  it('refuses Python imports of js, pyodide_js and pyodide.http (and drops cached ones)', (ctx) => {
    if (skipTestIfMissing(ctx, spawnSync('python3', ['--version']).status !== 0 && 'python3 is not installed')) return
    const script = [
      'import sys, types',
      "for name in ('js', 'pyodide_js', 'pyodide', 'pyodide.http'):",
      '    sys.modules[name] = types.ModuleType(name)',
      "sys.modules['pyodide'].http = sys.modules['pyodide.http']",
      KERNEL_NETWORK_BLOCK_PY,
      'results = []',
      "for stmt in ('import js', 'import pyodide_js', 'import pyodide.http', 'from pyodide import http', 'from js import fetch'):",
      '    try:',
      '        exec(stmt, {})',
      "        results.append(stmt + ': imported')",
      '    except ImportError:',
      "        results.append(stmt + ': blocked')",
      'import json',
      "print('|'.join(results))",
    ].join('\n')
    const result = spawnSync('python3', ['-I', '-c', script], { encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.stdout.trim().split('|')).toEqual([
      'import js: blocked',
      'import pyodide_js: blocked',
      'import pyodide.http: blocked',
      'from pyodide import http: blocked',
      'from js import fetch: blocked',
    ])
  })
})
