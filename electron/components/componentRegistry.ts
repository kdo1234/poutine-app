/**
 * Every optional component Poutine knows (COMPONENTS SPEC CMP1 step 1): what it
 * is, how it is installed (kind), which Macs can run it, the lock that defines
 * what is installed, the sources its bytes come from, and the process it runs.
 * 9.2 added the adopters (mlx-lm, mlx-whisper, mlx-audio, the Hugging Face weight
 * sets, the external tools); 9.3 shows one Settings -> Components row per entry.
 */
import type { ComponentKind } from '../../src/domain/componentInstallState'
import type { ComponentGroup } from '../../src/platform/componentPlatformTypes'
import type { ComponentEcosystem } from './componentSources'
import { externalTools } from './externalTools'
import { huggingFaceWeightSets } from './huggingFaceWeights'
import { pythonComponents } from './pythonComponents'
import { pythonRuntimeComponentId } from './pythonRuntime'

export type ComponentRegistryEntry = {
  id: string
  label: string
  /** One line: what the component is for. */
  purpose: string
  kind: ComponentKind
  platforms: readonly NodeJS.Platform[]
  /** Only these CPU architectures (MLX: Apple silicon only). */
  arch?: readonly string[]
  /** What defines the installed bytes. */
  lock: string
  /** Where its bytes come from (componentSources.ts). */
  sources: readonly ComponentEcosystem[]
  /** The process it runs, if any (stopped before Remove). */
  process?: string
  /** Its group in Settings -> Components. */
  group: ComponentGroup
}

const systemComponents: ReadonlyArray<Pick<ComponentRegistryEntry, 'id' | 'label' | 'purpose' | 'kind' | 'lock'>> = [
  { id: 'apple-speech', label: 'Apple Speech', purpose: 'Transcribes on this Mac with the speech model macOS manages.', kind: 'system', lock: 'macOS' },
  { id: 'apple-foundation-models', label: 'Apple Foundation Models', purpose: 'The on-device chat model macOS manages.', kind: 'system', lock: 'macOS' },
  { id: 'codex-cli', label: 'Codex CLI', purpose: 'Runs Codex agent turns; updated with the app.', kind: 'builtin', lock: 'package-lock.json' },
  { id: 'copilot-cli', label: 'Copilot CLI', purpose: 'Runs GitHub Copilot agent turns; updated with the app.', kind: 'builtin', lock: 'package-lock.json' },
]

export const componentRegistry: readonly ComponentRegistryEntry[] = [
  {
    id: pythonRuntimeComponentId,
    label: 'Python runtime',
    purpose: 'Runs sandboxed agents and the Learn Python kernel.',
    kind: 'managed',
    platforms: ['darwin'],
    arch: ['arm64', 'x64'],
    lock: 'sandbox/runtime-lock.json',
    sources: ['generic', 'pypi'],
    process: 'sandboxed agent and Learn kernel runs',
    group: 'runtimes',
  },
  {
    // Models in the local Ollama (the Ollama app itself is the user's install). Each
    // tag downloads either directly (Ollama pulls from its own registry) or from the
    // Hugging Face source: the catalog's pinned GGUF files (ollamaModels.ts).
    id: 'ollama-models',
    label: 'Ollama models',
    purpose: 'Chat and embedding models served by the Ollama app on this Mac.',
    kind: 'external',
    platforms: ['darwin'],
    lock: 'src/config/onDeviceModelCatalog.json',
    sources: ['huggingface'],
    group: 'external',
  },
  ...Object.values(pythonComponents).map((component): ComponentRegistryEntry => ({
    id: component.id,
    label: component.label,
    purpose: component.purpose,
    kind: 'managed',
    platforms: ['darwin'],
    arch: ['arm64'],
    lock: component.lockPath,
    sources: ['generic', 'pypi'],
    process: component.id === 'mlx-lm' ? 'mlx_lm.server' : 'transcription runs',
    group: 'runtimes',
  })),
  ...huggingFaceWeightSets.map((set): ComponentRegistryEntry => ({
    id: set.id,
    label: set.label,
    purpose: `${set.repo} at a pinned revision, read offline by the MLX and whisper.cpp engines.`,
    kind: 'managed',
    platforms: ['darwin'],
    lock: 'components/locks/huggingface-weights.lock.json',
    sources: ['huggingface'],
    group: 'weights',
  })),
  // Installed by the user; read-only rows (externalTools.ts).
  ...externalTools.map((tool): ComponentRegistryEntry => ({
    id: tool.id,
    label: tool.label,
    purpose: tool.purpose,
    kind: 'external',
    platforms: ['darwin'],
    lock: 'none (installed by the user)',
    sources: [],
    group: 'external',
  })),
  // Managed by macOS or shipped in the app: shown, never installed or removed.
  ...systemComponents.map((entry): ComponentRegistryEntry => ({ ...entry, platforms: ['darwin'], sources: [], group: 'system' })),
]

export function componentEntry(id: string): ComponentRegistryEntry | undefined {
  return componentRegistry.find((entry) => entry.id === id)
}
