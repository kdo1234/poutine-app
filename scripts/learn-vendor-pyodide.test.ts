import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CORE_FILES,
  FETCH_TIMEOUT_MS,
  PYODIDE_VERSION,
  readPinnedHashes,
  vendorPyodide,
} from './learn-vendor-pyodide.mjs'
import { abortedRequestFinished } from '../src/test/eventWaits'
import { useTempDirs } from '../src/test/tempDirs'
import { at } from '../src/test/at'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

function sha256Hex(body: string) {
  return createHash('sha256').update(body).digest('hex')
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address == null || typeof address === 'string') throw new Error('test server has no port')
      resolve(address.port)
    })
  })
}

async function closeServer(server: Server) {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

describe('Pyodide vendor download', () => {
  it('pins a sha256 for every core file of this version', async () => {
    expect(FETCH_TIMEOUT_MS).toBeGreaterThan(0)
    expect(FETCH_TIMEOUT_MS).toBeLessThanOrEqual(120_000)
    const pinned = await readPinnedHashes()
    expect(pinned.version).toBe(PYODIDE_VERSION)
    expect(PYODIDE_VERSION).toBe('314.0.7')
    for (const name of CORE_FILES) {
      expect(pinned.files[name]).toMatch(/^[a-f0-9]{64}$/)
    }
  })

  it('aborts a core fetch when the server never responds', async () => {
    const server = createServer(() => {})
    const port = await listen(server)
    const outDir = temp.make('poutine-pyodide-stall-')
    const started = Date.now()
    try {
      await expect(
        vendorPyodide({
          baseUrl: `http://127.0.0.1:${port}`,
          outDir,
          timeoutMs: 300,
          hashes: await readPinnedHashes(),
        }),
      ).rejects.toThrow(/aborted after 300ms/)
      expect(Date.now() - started).toBeLessThan(5_000)
      await abortedRequestFinished()
    } finally {
      await closeServer(server)
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('fails a wrong pyodide.asm.wasm hash and does not leave a cache hit', async () => {
    const wheel = 'wheel-bytes'
    const bodies: Record<string, string> = {
      'pyodide-lock.json': JSON.stringify({
        packages: { numpy: { file_name: 'numpy-test.whl', sha256: sha256Hex(wheel) } },
      }),
      'pyodide.mjs': 'mjs-bytes',
      'pyodide.js': 'js-bytes',
      'pyodide.asm.mjs': 'asm-mjs-bytes',
      'pyodide.asm.wasm': 'not-the-real-wasm',
      'python_stdlib.zip': 'stdlib-bytes',
      'numpy-test.whl': wheel,
    }
    const files: Record<string, string> = {}
    for (const name of CORE_FILES) files[name] = sha256Hex(at(bodies, name))
    files['pyodide.asm.wasm'] = 'a'.repeat(64)
    const hashes = { version: PYODIDE_VERSION, files }

    let wasmRequests = 0
    const server = createServer((req, res) => {
      const name = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.slice(1)
      if (name === 'pyodide.asm.wasm') wasmRequests += 1
      const body = bodies[name]
      if (body == null) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200)
      res.end(body)
    })
    const port = await listen(server)
    const outDir = temp.make('poutine-pyodide-hash-')
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, 'pyodide.asm.wasm'), at(bodies, 'pyodide.asm.wasm'))
    const wasmPath = join(outDir, 'pyodide.asm.wasm')

    try {
      await expect(
        vendorPyodide({
          baseUrl: `http://127.0.0.1:${port}`,
          outDir,
          timeoutMs: 5_000,
          hashes,
        }),
      ).rejects.toThrow(/sha256 mismatch[\s\S]*pyodide\.asm\.wasm/)
      expect(existsSync(wasmPath)).toBe(false)
      expect(wasmRequests).toBe(1)

      await expect(
        vendorPyodide({
          baseUrl: `http://127.0.0.1:${port}`,
          outDir,
          timeoutMs: 5_000,
          hashes,
        }),
      ).rejects.toThrow(/sha256 mismatch[\s\S]*pyodide\.asm\.wasm/)
      expect(existsSync(wasmPath)).toBe(false)
      expect(wasmRequests).toBe(2)
    } finally {
      await closeServer(server)
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
