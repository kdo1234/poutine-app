import { defaultMobileMlxModelId, mlxModelCatalog } from '../config/appConfig'
import { isMacDesktopHarness } from './harnessRegistry'
import type { ModelConfig } from './types'
import { compareCodePoints } from './compareCodePoints'

/** The on-device list's settle state. Passed in so this module does not import the availability owner. */
export type DeviceModelCatalogStatus = 'loading' | 'ready' | 'unavailable'

/** Same words as `MobileModelCatalog.paperNormalizationNeedsModelHint` (the parity test pins both). */
export const aiTitlesNeedModelHint = 'AI titles need a model'

const residentStates = new Set(['loaded', 'loading'])
const selectedUsableStates = new Set(['loaded', 'loading', 'installed'])

/**
 * The model a page editor's title cleanup already picks (`paperNormalizationModelId`):
 * the selected id when it is resident or installed, else the resident one (ids sorted),
 * else an installed one with the device default first. Nil when none is installed.
 * No second model is fetched.
 */
function isStateMap(
  value: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): value is ReadonlyMap<string, string> {
  return value instanceof Map
}

function modelStateMap(
  modelStates: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  if (isStateMap(modelStates)) return modelStates
  const states = new Map<string, string>()
  for (const id of Object.keys(modelStates)) {
    const state = modelStates[id]
    if (typeof state === 'string') states.set(id, state)
  }
  return states
}

export function deviceEditorModelId(
  modelStates: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  selectedModelId?: string | null,
): string | null {
  const states = modelStateMap(modelStates)
  if (selectedModelId && selectedUsableStates.has(states.get(selectedModelId) ?? '')) return selectedModelId
  const resident = [...states.entries()]
    .filter(([, state]) => residentStates.has(state))
    .map(([id]) => id)
    .sort(compareCodePoints)
  if (resident[0]) return resident[0]
  const order = [defaultMobileMlxModelId, ...mlxModelCatalog.map((model) => model.id)]
  return order.find((id) => states.get(id) === 'installed') ?? null
}

let deviceModelStates: ReadonlyMap<string, string> = new Map()
const deviceModelListeners = new Set<() => void>()

function publishDeviceModelStates(next: ReadonlyMap<string, string>): void {
  deviceModelStates = next
  for (const listener of [...deviceModelListeners]) listener()
}

/** The native MLX list the chat reads. The hook that owns the list publishes it. */
export function noteDeviceModelStates(entries: readonly { id: string; state: string }[]): void {
  publishDeviceModelStates(new Map(entries.map((entry) => [entry.id, entry.state])))
}

/** External-store subscription for readers (`useSyncExternalStore`); the snapshot is replaced on every publish. */
export function subscribeDeviceModelStates(listener: () => void): () => void {
  deviceModelListeners.add(listener)
  return () => { deviceModelListeners.delete(listener) }
}

export function deviceModelStatesSnapshot(): ReadonlyMap<string, string> {
  return deviceModelStates
}

export function resetDeviceEditorModelForTests(): void {
  publishDeviceModelStates(new Map())
}

function deviceModelDisplayName(modelId: string): string {
  return mlxModelCatalog.find((model) => model.id === modelId)?.displayName
    ?? (modelId.includes('/') ? modelId.split('/').pop() || modelId : modelId)
}

export function deviceModelHereLabel(modelId: string): string {
  return `Use ${deviceModelDisplayName(modelId)} here`
}

export type MacHarnessDeviceOffer =
  | { kind: 'switch'; modelId: string; label: string }
  | { kind: 'missing'; hint: string }

/**
 * On iOS, a chat still showing a Mac-only harness. `switch` names the device model the
 * page editors use; `missing` is the existing no-model hint. Null while the list is
 * loading, off iOS, or when the chat's model is not a Mac harness.
 */
export function macHarnessDeviceOffer(
  chatModel: ModelConfig,
  selectedModel: ModelConfig,
  onMobile: boolean,
  catalog: DeviceModelCatalogStatus,
): MacHarnessDeviceOffer | null {
  if (!onMobile || !isMacDesktopHarness(chatModel.provider)) return null
  if (catalog === 'loading') return null
  const selectedId = selectedModel.provider === 'mlx' ? selectedModel.model : null
  const modelId = deviceEditorModelId(deviceModelStates, selectedId)
  if (!modelId) return { kind: 'missing', hint: aiTitlesNeedModelHint }
  return { kind: 'switch', modelId, label: deviceModelHereLabel(modelId) }
}

/**
 * The send block when a Mac harness has no device model: skip generation, show the hint. '' otherwise.
 * A list still loading counts as "no model yet", so a send during the load shows the hint too.
 */
export function macHarnessGenerationHint(chatModel: ModelConfig, onMobile: boolean): string {
  if (!onMobile || !isMacDesktopHarness(chatModel.provider)) return ''
  return deviceEditorModelId(deviceModelStates) ? '' : aiTitlesNeedModelHint
}
