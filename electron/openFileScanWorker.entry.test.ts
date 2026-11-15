import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

describe('the packaged main build', () => {
  it('emits openFileScanWorker.js beside main.js from electron/openFileScanWorker.ts', async () => {
    const { loadConfigFromFile } = await import('electron-vite')
    // electron-vite writes electron.vite.config.<ms>.mjs in configRoot, imports it, then deletes it.
    // The repo root is visible to a parallel gate's clean-tree check for that whole import.
    const scratchDir = resolve(repoRoot, 'node_modules/.vite-temp', `poutine-config-${process.pid}`)
    mkdirSync(scratchDir, { recursive: true })
    let loaded: Awaited<ReturnType<typeof loadConfigFromFile>> | undefined
    try {
      loaded = await loadConfigFromFile(
        { command: 'build', mode: 'production' },
        resolve(repoRoot, 'electron.vite.config.ts'),
        scratchDir,
        'error',
      )
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
    const entry = loaded?.config.main?.build?.lib && 'entry' in loaded.config.main.build.lib
      ? loaded.config.main.build.lib.entry
      : null
    const output = loaded?.config.main?.build?.rollupOptions?.output
    const entryFileNames = output && !Array.isArray(output) ? output.entryFileNames : null
    expect(entry).toMatchObject({
      main: resolve(repoRoot, 'electron/main.ts'),
      openFileScanWorker: resolve(repoRoot, 'electron/openFileScanWorker.ts'),
    })
    expect(entryFileNames).toBe('[name].js')
    expect(existsSync(resolve(repoRoot, 'electron/openFileScanWorker.ts'))).toBe(true)
  })

  it('has one esbuild: electron-vite bundles no copy of its own, so the gate wrapper binary fits it', () => {
    const lock = JSON.parse(readFileSync(resolve(repoRoot, 'package-lock.json'), 'utf8')) as { packages: Record<string, unknown> }
    expect(Object.keys(lock.packages).filter((name) => /^node_modules\/(?:.+\/)?esbuild$/u.test(name))).toEqual(['node_modules/esbuild'])
  })

  it('has one esbuild installed: a stale node_modules with electron-vite\'s own copy stops the gate wrapper\'s service ("The service was stopped")', () => {
    const installedPath = resolve(repoRoot, 'node_modules/.package-lock.json')
    if (!existsSync(installedPath)) return
    const installed = JSON.parse(readFileSync(installedPath, 'utf8')) as { packages: Record<string, unknown> }
    const copies = Object.keys(installed.packages).filter((name) => /^node_modules\/(?:.+\/)?esbuild$/u.test(name))
    expect(copies, 'node_modules is older than package-lock.json: run npm ci').toEqual(['node_modules/esbuild'])
  })
})
