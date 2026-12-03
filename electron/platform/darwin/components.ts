import sandboxRuntimeLock from '../../../sandbox/runtime-lock.json' with { type: 'json' }
import { componentRegistry, type ComponentRegistryEntry } from '../../components/componentRegistry'
import type { PythonRuntimeLock } from '../../components/pythonRuntime'

export type DesktopRuntime = {
  available: boolean
  list: () => readonly ComponentRegistryEntry[]
  startPythonAgent: boolean
  startLearnKernel: boolean
  startClaude: boolean
  startCopilot: boolean
  lock: PythonRuntimeLock | null
}

/** Today's Mac component list and the macOS CPython lock. Claude, Copilot, the Python agent, and Learn start here. */
export const macComponents: DesktopRuntime = {
  available: true,
  list: (): readonly ComponentRegistryEntry[] => componentRegistry,
  startPythonAgent: true,
  startLearnKernel: true,
  startClaude: true,
  startCopilot: true,
  lock: sandboxRuntimeLock,
}
