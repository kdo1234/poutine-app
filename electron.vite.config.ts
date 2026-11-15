import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { rendererCspPlugin } from './electron/rendererCsp'
import { devJsonImportAttributePlugin } from './tests/support/devJsonImportAttributePlugin'

function currentGitSha(): string {
  try {
    const sha = execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const dirty = execFileSync('/usr/bin/git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
    return dirty ? `${sha}-dirty` : sha
  } catch {
    return ''
  }
}

function currentGitBranch(): string {
  try {
    return execFileSync('/usr/bin/git', ['branch', '--show-current'], { encoding: 'utf8' }).trim()
      || execFileSync('/usr/bin/git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

export default defineConfig({
  main: {
    build: {
      lib: {
        // Main, plus the device index service (an Electron utility process) and its worker
        // threads, built beside main.js: main forks out/main/indexService.js, which starts
        // out/main/indexWriterWorker.js and out/main/indexReaderWorker.js from its own folder
        // (inside app.asar when packaged). Main also starts out/main/openFileScanWorker.js, the
        // git lock sweep's process walk (electron/openFileHolders.ts).
        entry: {
          main: resolve(__dirname, 'electron/main.ts'),
          indexService: resolve(__dirname, 'electron/indexService/indexServiceMain.ts'),
          indexWriterWorker: resolve(__dirname, 'electron/indexService/writerWorker.ts'),
          indexReaderWorker: resolve(__dirname, 'electron/indexService/readerWorker.ts'),
          openFileScanWorker: resolve(__dirname, 'electron/openFileScanWorker.ts'),
        },
        formats: ['es'],
      },
      rollupOptions: {
        output: {
          entryFileNames: '[name].js',
        },
      },
    },
  },
  preload: {
    build: {
      lib: {
        entry: resolve(__dirname, 'electron/preload.ts'),
        formats: ['cjs'],
      },
      rollupOptions: {
        output: {
          entryFileNames: 'preload.cjs',
        },
      },
    },
  },
  renderer: {
    root: '.',
    plugins: [react(), devJsonImportAttributePlugin(), rendererCspPlugin()],
    define: {
      'import.meta.env.VITE_POUTINE_GIT_SHA': JSON.stringify(currentGitSha()),
      'import.meta.env.VITE_POUTINE_GIT_BRANCH': JSON.stringify(currentGitBranch()),
    },
    server: {
      host: '127.0.0.1',
      port: Number(process.env.POUTINE_DEV_PORT ?? 5173),
      strictPort: true,
      watch: {
        ignored: ['**/.codex/**'],
      },
    },
    build: {
      outDir: 'dist',
      // electron-vite leaves the renderer unminified by default; the startup chunk budget
      // (tests/perf/bundleBudget.perf.test.ts) counts minified bytes like the mobile build.
      minify: 'esbuild',
      rollupOptions: {
        input: resolve(__dirname, 'index.html'),
      },
    },
  },
})
