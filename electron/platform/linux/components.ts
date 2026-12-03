import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join as posixJoin } from 'node:path/posix'
import { slashPath } from '../../../src/domain/vaultPathIdentity'
import linuxPythonLock from './cpython-aarch64.lock.json' with { type: 'json' }
import type { ComponentRegistryEntry } from '../../components/componentRegistry'
import { probeToolVersion } from '../../components/componentInstaller'
import type { PythonRuntimeLock } from '../../components/pythonRuntime'
import type { DesktopRuntime } from '../darwin/components'

/** Linux CPython for both arches. This file is not sandbox/runtime-lock.json. */
export const linuxPythonRuntimeLock = linuxPythonLock as PythonRuntimeLock

export const linuxPythonRuntimeLockPath = 'electron/platform/linux/cpython-aarch64.lock.json'

const linuxToolIds = {
  'ollama-models': 'ollama-app',
  'ollama-app': 'ollama-app',
  ffmpeg: 'ffmpeg',
  'whisper-cpp': 'whisper-cpp',
  git: 'git',
} as const

/** Fixed Linux paths for the tools the user installs. No PATH lookup and no Mac locations. */
export function linuxToolPaths(): Record<'ollama-app' | 'ffmpeg' | 'whisper-cpp' | 'git', readonly string[]> {
  const userBin = posixJoin(slashPath(homedir()), '.local', 'bin')
  return {
    'ollama-app': ['/usr/bin/ollama', posixJoin(userBin, 'ollama')],
    ffmpeg: ['/usr/bin/ffmpeg', posixJoin(userBin, 'ffmpeg')],
    'whisper-cpp': [posixJoin(userBin, 'whisper-cli'), '/usr/local/bin/whisper-cli'],
    git: ['/usr/bin/git', '/usr/local/bin/git'],
  }
}

/** Paths for a Linux component id. `ollama-models` uses the Ollama binary. No Mac locations. */
export function linuxFoundToolPaths(id: string, exists: (path: string) => boolean): string[] {
  const key = linuxToolIds[id as keyof typeof linuxToolIds]
  if (!key) return []
  return linuxToolPaths()[key].filter((path) => exists(path))
}

/** Where the user installs a Linux tool. Null when this id is not one of those tools. */
export function linuxToolHint(id: string): string | null {
  const first = linuxFoundToolPaths(id, () => true)[0]
  return first ? `Install it at ${first}.` : null
}

export async function linuxExternalToolStatus(
  id: string,
  deps: { exists?: (path: string) => boolean; probe?: (file: string) => Promise<string | null> } = {},
): Promise<{ id: string; path: string | null; version: string | null } | null> {
  if (linuxFoundToolPaths(id, () => true).length === 0) return null
  const path = linuxFoundToolPaths(id, deps.exists ?? existsSync)[0] ?? null
  if (!path) return { id, path: null, version: null }
  const args = id === 'ffmpeg' ? ['-version'] : ['--version']
  const version = deps.probe ? await deps.probe(path) : await probeToolVersion(path, args)
  return { id, path, version }
}

function linuxComponentList(): readonly ComponentRegistryEntry[] {
  const tools = linuxToolPaths()
  return [
    {
      id: 'python-runtime',
      label: 'Python runtime',
      purpose: 'Pinned CPython for the Python agent and the Learn kernel. Both start inside bubblewrap. arm64 installs the aarch64 archive and x64 installs the x86_64 archive.',
      kind: 'managed',
      platforms: ['linux'],
      arch: ['arm64', 'x64'],
      lock: linuxPythonRuntimeLockPath,
      sources: ['generic', 'pypi'],
      group: 'runtimes',
    },
    {
      id: 'ollama-models',
      label: 'Ollama models',
      purpose: `Chat and embedding models served by Ollama at ${tools['ollama-app'][0]}.`,
      kind: 'external',
      platforms: ['linux'],
      lock: 'src/config/onDeviceModelCatalog.json',
      sources: ['huggingface'],
      group: 'external',
    },
    {
      id: 'ffmpeg',
      label: 'ffmpeg',
      purpose: `Converts recordings. Looked up at ${tools.ffmpeg.join(', ')}.`,
      kind: 'external',
      platforms: ['linux'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'whisper-cpp',
      label: 'whisper.cpp',
      purpose: `Transcribes with whisper-cli at ${tools['whisper-cpp'].join(', ')}.`,
      kind: 'external',
      platforms: ['linux'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'git',
      label: 'git',
      purpose: `Backs up and syncs vaults. Looked up at ${tools.git.join(', ')}.`,
      kind: 'external',
      platforms: ['linux'],
      lock: 'none (installed by the user)',
      sources: [],
      group: 'external',
    },
    {
      id: 'ggml-base-en',
      label: 'whisper.cpp base.en model',
      purpose: 'Pinned ggml-base-en weights for whisper.cpp.',
      kind: 'managed',
      platforms: ['linux'],
      lock: 'components/locks/huggingface-weights.lock.json',
      sources: ['huggingface'],
      group: 'weights',
    },
    {
      id: 'ggml-distil-large-v3',
      label: 'whisper.cpp Distil-Whisper large-v3 model',
      purpose: 'Pinned ggml-distil-large-v3 weights for whisper.cpp.',
      kind: 'managed',
      platforms: ['linux'],
      lock: 'components/locks/huggingface-weights.lock.json',
      sources: ['huggingface'],
      group: 'weights',
    },
    {
      id: 'codex-cli',
      label: 'Codex CLI',
      purpose: 'Ships with the app. Codex keeps its own sandbox.',
      kind: 'builtin',
      platforms: ['linux'],
      lock: 'package-lock.json',
      sources: [],
      group: 'system',
    },
    {
      id: 'copilot-cli',
      label: 'Copilot CLI',
      purpose: 'Ships with the app. Copilot starts without bubblewrap.',
      kind: 'builtin',
      platforms: ['linux'],
      lock: 'package-lock.json',
      sources: [],
      group: 'system',
    },
  ]
}

/** Linux component list. Claude, the Python agent, and Learn start inside bubblewrap. Copilot and Codex do not. */
export const linuxComponents: DesktopRuntime = {
  available: true,
  list: linuxComponentList,
  startPythonAgent: true,
  startLearnKernel: true,
  startClaude: true,
  startCopilot: true,
  lock: linuxPythonRuntimeLock,
}
