import { catalogModelRoles, defaultMobileMlxModelId } from '../config/appConfig'
import { bestFittingCatalogModel, catalogModelFits, smallestCatalogModelId, type DeviceMemory } from '../domain/onDeviceModels'
import type { ModelConfig } from '../domain/types'
import { isIPadDeviceClass, isMobileDeviceClass, type DeviceClass } from './deviceClass'

/**
 * Default-model policy: the first-run model must fit the machine. Desktop
 * picks the highest-tier Ollama model whose catalog estimate fits installed
 * RAM (55% budget, weights + KV + overhead + margin). Mobile picks an MLX
 * model from process-available memory. Unknown memory falls back to the small
 * model — never to a 20 GB default, and never to a 4B weight we have not measured.
 *
 * gemma4:12b (7.6 GB on disk) scored 0.982 on task extraction in the E4
 * eval against qwen3.6:27b's 0.949, at ~2.4 s instead of ~161 s. It is the
 * highest catalog tier, so it is the Mac default wherever that estimate fits.
 * Bigger models stay selectable. iPhone stays on Qwen3.5 2B when that fits
 * (measured as good as Gemma 4 E2B, smaller download). iPad steps up to the
 * best MLX model that fits — Qwen3.5 4B on a device with room — and steps down
 * when the preferred model does not fit.
 */

export const smallDesktopFallbackModel: ModelConfig = { provider: 'ollama', model: catalogModelRoles.macFallback }

export function defaultDesktopModelForMemory(totalMemoryBytes: number | null | undefined): ModelConfig {
  if (typeof totalMemoryBytes !== 'number' || !Number.isFinite(totalMemoryBytes) || totalMemoryBytes <= 0) {
    return smallDesktopFallbackModel
  }
  const best = bestFittingCatalogModel({ platform: 'mac', totalBytes: totalMemoryBytes }, 'ollama')
  return best ? { provider: 'ollama', model: best.id } : smallDesktopFallbackModel
}

function positiveBytes(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function defaultMobileMlxModelIdForDeviceClass(deviceClass: DeviceClass, availableBytes?: number | null): string {
  // No reading yet: the small model on both iPhone and iPad. A 4B weight is not
  // assumed to fit an iPad we have not measured.
  if (!positiveBytes(availableBytes)) return defaultMobileMlxModelId
  const memory: DeviceMemory = { platform: 'ios', availableBytes }
  if (!isIPadDeviceClass(deviceClass) && catalogModelFits(defaultMobileMlxModelId, memory) !== false) {
    return defaultMobileMlxModelId
  }
  return bestFittingCatalogModel(memory, 'mlx-swift')?.id
    ?? smallestCatalogModelId('ios', 'mlx-swift')
    ?? defaultMobileMlxModelId
}

/**
 * The MLX model the mobile boot makes sure is downloaded: this device's
 * default, and only when the resolved selection IS that default — a fresh
 * install, a stale saved id migrated to the default, or an interrupted
 * first-run download. A valid saved selection of any other model gets no
 * download, so another device class's default can never replace it.
 */
export function mobileBootDownloadModelId(selected: ModelConfig, deviceClass: DeviceClass, availableBytes?: number | null): string | null {
  if (!isMobileDeviceClass(deviceClass)) return null
  const deviceDefaultId = defaultMobileMlxModelIdForDeviceClass(deviceClass, availableBytes)
  return selected.provider === 'mlx' && selected.model === deviceDefaultId ? deviceDefaultId : null
}
