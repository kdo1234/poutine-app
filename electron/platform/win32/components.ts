import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import windowsPythonArm64Lock from './cpython-arm64.lock.json' with { type: 'json' }
import windowsPythonLock from './cpython-x64.lock.json' with { type: 'json' }
import type { ComponentRegistryEntry } from '../../components/componentRegistry'
import { probeToolVersion } from '../../components/componentInstaller'
import type { PythonRuntimeArch, PythonRuntimeLock } from '../../components/pythonRuntime'
import type { DesktopRuntime } from '../darwin/components'

/** The Windows x64 CPython lock. The Windows locks are not sandbox/runtime-lock.json. */
export const windowsPythonRuntimeLock = windowsPythonLock as PythonRuntimeLock

export const windowsPythonRuntimeLockPath = 'electron/platform/win32/cpython-x64.lock.json'

export const windowsPythonArm64RuntimeLock = windowsPythonArm64Lock as PythonRuntimeLock

/** The CPython lock for this Windows arch. x64 and arm64 are separate files. */
export function windowsPythonRuntimeLockFor(arch: PythonRuntimeArch): PythonRuntimeLock {
  return arch === 'arm64' ? windowsPythonArm64RuntimeLock : windowsPythonRuntimeLock
}

/** Refuse a Windows lock whose archive is the other arch or a Mac build. */
export function assertWindowsCpythonLock(lock: PythonRuntimeLock, arch: PythonRuntimeArch): void {
  const filename = lock.python.artifacts[arch]?.filename ?? ''
  const expected = arch === 'arm64' ? 'aarch64-pc-windows' : 'x86_64-pc-windows'
  const other = arch === 'arm64' ? 'x86_64-pc-windows' : 'aarch64-pc-windows'
  if (!filename.includes(expected) || filename.includes(other) || filename.includes('apple-darwin')) {
    throw new Error(`Settings on Windows installs the ${arch} CPython lock.`)
  }
}

function localAppData(): string {
  return process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
}

const windowsToolIds = {
  'ollama-models': 'ollama-app',
  'ollama-app': 'ollama-app',
  ffmpeg: 'ffmpeg',
  'whisper-cpp': 'whisper-cpp',
  git: 'git',
} as const

/** Fixed Windows paths for the tools the user installs. No PATH lookup and no Mac locations. */
export function windowsToolPaths(): Record<'ollama-app' | 'ffmpeg' | 'whisper-cpp' | 'git', readonly string[]> {
  const userBin = join(homedir(), '.local', 'bin')
  const local = localAppData()
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  return {
    'ollama-app': [join(local, 'Programs', 'Ollama', 'ollama.exe')],
    ffmpeg: [join(userBin, 'ffmpeg.exe'), join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe')],
    'whisper-cpp': [join(userBin, 'whisper-cli.exe'), join(local, 'Programs', 'whisper.cpp', 'whisper-cli.exe')],
    git: [join(userBin, 'git.exe'), join(programFiles, 'Git', 'cmd', 'git.exe')],
  }
}

/** Paths for a Windows component id. `ollama-models` uses the Ollama app binary. No Mac locations. */
export function windowsFoundToolPaths(id: string, exists: (path: string) => boolean): string[] {
  const key = windowsToolIds[id as keyof typeof windowsToolIds]
  if (!key) return []
  return windowsToolPaths()[key].filter((path) => exists(path))
}

/** Where the user installs a Windows tool. Null when this id is not one of those tools. */
export function windowsToolHint(id: string): string | null {
  const first = windowsFoundToolPaths(id, () => true)[0]
  return first ? `Install it at ${first}.` : null
}

export async function windowsExternalToolStatus(
  id: string,
  deps: { exists?: (path: string) => boolean; probe?: (file: string) => Promise<string | null> } = {},
): Promise<{ id: string; path: string | null; version: string | null } | null> {
  if (windowsFoundToolPaths(id, () => true).length === 0) return null
  const path = windowsFoundToolPaths(id, deps.exists ?? existsSync)[0] ?? null
  if (!path) return { id, path: null, version: null }
  const args = id === 'ffmpeg' ? ['-version'] : ['--version']
  const version = deps.probe ? await deps.probe(path) : await probeToolVersion(path, args)
  return { id, path, version }
}

function windowsComponentList(): readonly ComponentRegistryEntry[] {
  const tools = windowsToolPaths()
  return [
    {
      id: 'python-runtime',
      label: 'Python runtime',
      purpose: 'Pinned x64 or arm64 CPython for the Python agent and the Learn kernel. Neither is wrapped in an OS sandbox.',
      kind: 'managed',
      platforms: ['win32'],
      arch: ['x64', 'arm64'],
      lock: windowsPythonRuntimeLockPath,
      sources: ['generic', 'pypi'],
      group: 'runtimes',
    },
    {
      id: 'ollama-models',
      label: 'Ollama models',
      purpose: `Chat and embedding models served by Ollama at ${tools['ollama-app'][0]}.`,
      kind: 'external',
      platforms: ['win32'],
      lock: 'src/config/onDeviceModelCatalog.json',
      sources: ['huggingface'],
      group: 'external',
    },
    {
      id: 'ffmpeg',
      label: 'ffmpeg',
      purpose: `Converts recordings. Looked up at ${tools.ffmpeg.join(', ')}.`,
      kind: 'external',
      platforms: ['win32'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'whisper-cpp',
      label: 'whisper.cpp',
      purpose: `Transcribes with whisper-cli.exe at ${tools['whisper-cpp'].join(', ')}.`,
      kind: 'external',
      platforms: ['win32'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'git',
      label: 'git',
      purpose: `Backs up and syncs vaults. Looked up at ${tools.git.join(', ')}.`,
      kind: 'external',
      platforms: ['win32'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'ggml-base-en',
      label: 'whisper.cpp base.en model',
      purpose: 'Pinned ggml-base-en weights for whisper.cpp.',
      kind: 'managed',
      platforms: ['win32'],
      lock: 'components/locks/huggingface-weights.lock.json',
      sources: ['huggingface'],
      group: 'weights',
    },
    {
      id: 'ggml-distil-large-v3',
      label: 'whisper.cpp Distil-Whisper large-v3 model',
      purpose: 'Pinned ggml-distil-large-v3 weights for whisper.cpp.',
      kind: 'managed',
      platforms: ['win32'],
      lock: 'components/locks/huggingface-weights.lock.json',
      sources: ['huggingface'],
      group: 'weights',
    },
    {
      id: 'codex-cli',
      label: 'Codex CLI',
      purpose: 'Ships with the app. Codex keeps its own sandbox.',
      kind: 'builtin',
      platforms: ['win32'],
      lock: 'package-lock.json',
      sources: [],
      group: 'system',
    },
    {
      id: 'copilot-cli',
      label: 'Copilot CLI',
      purpose: 'Ships with the app. Copilot starts without an OS sandbox.',
      kind: 'builtin',
      platforms: ['win32'],
      lock: 'package-lock.json',
      sources: [],
      group: 'system',
    },
  ]
}

/** Windows component list. Claude, Copilot, the Python agent, and Learn start without an OS sandbox. */
export const windowsComponents: DesktopRuntime = {
  available: true,
  list: windowsComponentList,
  startPythonAgent: true,
  startLearnKernel: true,
  startClaude: true,
  startCopilot: true,
  // The Python agent, the Learn kernel, and their status read this field, so it follows the machine.
  lock: windowsPythonRuntimeLockFor(process.arch === 'arm64' ? 'arm64' : 'x64'),
}
