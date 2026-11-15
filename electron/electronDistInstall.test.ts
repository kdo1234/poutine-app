import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  createDirectory,
  completeElectronInstall,
  ensureDelegatingElectronInstall,
  partialAppInside,
  fileExistsOsError,
} = require('./electronDistInstall.cjs') as {
  createDirectory: (dir: string) => void
  completeElectronInstall: (options: {
    electronDir: string
    version: string
    platformPath: string
    run: () => { status: number | null; stderr?: string }
    timeoutMs?: number
  }) => number
  ensureDelegatingElectronInstall: (installJs?: string) => boolean
  partialAppInside: (electronDir: string) => string | null
  fileExistsOsError: string
}

const platformPath = 'Electron.app/Contents/MacOS/Electron'
const made: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'poutine-electron-install-'))
  made.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Electron.app/Contents create', () => {
  it('succeeds when the directory already exists, including from several workers at once', async () => {
    const contents = join(tempDir(), 'Electron.app', 'Contents')
    mkdirSync(contents, { recursive: true })
    createDirectory(contents)
    createDirectory(contents)
    expect(existsSync(contents)).toBe(true)
    const modulePath = fileURLToPath(new URL('./electronDistInstall.cjs', import.meta.url))
    const workers = Array.from({ length: 8 }, () => new Promise<void>((resolve, reject) => {
      const worker = new Worker(`
        const { parentPort, workerData } = require('node:worker_threads')
        const { createDirectory } = require(workerData.module)
        try {
          createDirectory(workerData.dir)
          parentPort.postMessage('ok')
        } catch (error) {
          parentPort.postMessage(String(error && error.stack || error))
        }
      `, { eval: true, workerData: { module: modulePath, dir: contents } })
      worker.once('message', (message) => {
        void worker.terminate()
        if (message === 'ok') resolve()
        else reject(new Error(String(message)))
      })
      worker.once('error', (error) => {
        void worker.terminate()
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    }))
    await Promise.all(workers)
    expect(existsSync(contents)).toBe(true)
  })

  it('treats the native extractor File exists error as success when Contents and the executable are already there', () => {
    const electronDir = tempDir()
    const exe = join(electronDir, 'dist', platformPath)
    mkdirSync(join(exe, '..'), { recursive: true })
    writeFileSync(exe, '')
    const contents = join(electronDir, 'dist', 'Electron.app', 'Contents')
    const code = completeElectronInstall({
      electronDir,
      version: '9.9.9',
      platformPath,
      run: () => ({ status: 1, stderr: `creating ${contents} failed with ${fileExistsOsError}` }),
    })
    expect(code).toBe(0)
    expect(readFileSync(join(electronDir, 'path.txt'), 'utf8')).toBe(platformPath)
    expect(readFileSync(join(electronDir, 'dist', 'version'), 'utf8')).toBe('9.9.9')
  })

  it('retries a partial app inside this package and does not delete an Electron.app outside it', () => {
    const electronDir = tempDir()
    const outside = tempDir()
    const outsideApp = join(outside, 'Electron.app')
    mkdirSync(join(outsideApp, 'Contents'), { recursive: true })
    writeFileSync(join(outsideApp, 'Contents', 'keep'), 'stay')
    const linked = join(electronDir, 'dist')
    mkdirSync(linked, { recursive: true })
    symlinkSync(outsideApp, join(linked, 'Electron.app'))
    expect(partialAppInside(electronDir)).toBeNull()
    let calls = 0
    const code = completeElectronInstall({
      electronDir,
      version: '9.9.9',
      platformPath,
      run: () => {
        calls += 1
        return { status: 1, stderr: `creating ${join(linked, 'Electron.app', 'Contents')} failed with ${fileExistsOsError}` }
      },
    })
    expect(code).not.toBe(0)
    expect(calls).toBe(2)
    expect(readFileSync(join(outsideApp, 'Contents', 'keep'), 'utf8')).toBe('stay')
    expect(existsSync(outsideApp)).toBe(true)
  })

  it('removes a partial Electron.app inside the package and installs on the retry', () => {
    const electronDir = tempDir()
    const contents = join(electronDir, 'dist', 'Electron.app', 'Contents')
    mkdirSync(contents, { recursive: true })
    let calls = 0
    const code = completeElectronInstall({
      electronDir,
      version: '9.9.9',
      platformPath,
      run: () => {
        calls += 1
        if (calls === 1) return { status: 1, stderr: `creating ${contents} failed with ${fileExistsOsError}` }
        const exe = join(electronDir, 'dist', platformPath)
        mkdirSync(join(exe, '..'), { recursive: true })
        writeFileSync(exe, '')
        return { status: 0, stderr: '' }
      },
    })
    expect(code).toBe(0)
    expect(calls).toBe(2)
    expect(existsSync(join(electronDir, 'dist', platformPath))).toBe(true)
  })

  it('runs two installs one at a time', async () => {
    const electronDir = tempDir()
    const log = join(electronDir, 'log')
    writeFileSync(log, '')
    const script = `
      const { completeElectronInstall } = require(process.env.MODULE)
      const { writeFileSync, mkdirSync } = require('node:fs')
      const { join } = require('node:path')
      const code = completeElectronInstall({
        electronDir: process.env.DIR,
        version: '9.9.9',
        platformPath: ${JSON.stringify(platformPath)},
        timeoutMs: 5000,
        run: () => {
          const start = Date.now()
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80)
          writeFileSync(process.env.LOG, process.pid + ' ' + start + ' ' + Date.now() + '\\n', { flag: 'a' })
          return { status: 0, stderr: '' }
        },
      })
      process.exit(code)
    `
    const modulePath = fileURLToPath(new URL('./electronDistInstall.cjs', import.meta.url))
    const children = [0, 1].map(() => spawn(process.execPath, ['-e', script], {
      env: { ...process.env, MODULE: modulePath, DIR: electronDir, LOG: log },
    }))
    const codes = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => resolve(code ?? 1))
    })))
    expect(codes).toEqual([0, 0])
    const spans = readFileSync(log, 'utf8').trim().split('\n').map((line) => line.split(' ').map(Number))
    expect(spans).toHaveLength(2)
    const [first, second] = spans.sort((left, right) => (left[1] ?? 0) - (right[1] ?? 0))
    expect(first?.[2]).toBeLessThanOrEqual(second?.[1] ?? 0)
  })

  it('patches install.js once', () => {
    const dir = tempDir()
    const installJs = join(dir, 'install.js')
    writeFileSync(installJs, '#!/usr/bin/env node\nconsole.log("stock")\n')
    expect(ensureDelegatingElectronInstall(installJs)).toBe(true)
    expect(ensureDelegatingElectronInstall(installJs)).toBe(false)
    const text = readFileSync(installJs, 'utf8')
    expect(text.startsWith('#!/usr/bin/env node\n')).toBe(true)
    expect(text.match(/POUTINE_ELECTRON_INSTALL_CHILD/gu)).toHaveLength(1)
    execFileSync(process.execPath, ['--check', installJs], { stdio: 'ignore' })
  })

  it('does nothing when no install.js path is given', () => {
    const packaged = join(process.cwd(), 'node_modules', 'electron', 'install.js')
    const before = existsSync(packaged) ? readFileSync(packaged, 'utf8') : null
    expect(ensureDelegatingElectronInstall()).toBe(false)
    expect(ensureDelegatingElectronInstall('')).toBe(false)
    const after = existsSync(packaged) ? readFileSync(packaged, 'utf8') : null
    expect(after).toBe(before)
  })

  it('refuses the packaged install.js when this file is not the deps:rebuild command', () => {
    const packaged = join(process.cwd(), 'node_modules', 'electron', 'install.js')
    const before = existsSync(packaged) ? readFileSync(packaged, 'utf8') : null
    expect(() => ensureDelegatingElectronInstall(packaged)).toThrow(/deps:rebuild command/)
    const after = existsSync(packaged) ? readFileSync(packaged, 'utf8') : null
    expect(after).toBe(before)
    expect(after ?? '').not.toBe('')
  })
})
