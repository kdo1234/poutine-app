// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { catalogOllamaChatModels } from '../config/appConfig'
import { defaultDesktopModelForMemory, defaultMobileMlxModelIdForDeviceClass, smallDesktopFallbackModel } from './defaultModelPolicy'

const GiB = 1024 ** 3

describe('Mac default model', () => {
  it('is gemma4:12b on every Mac whose catalog budget fits it (best and fastest in the 2026-10 E4 eval)', () => {
    for (const gb of [16, 24, 32, 48, 64, 128]) {
      expect(defaultDesktopModelForMemory(gb * GiB), `${gb} GB`).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    }
  })

  it('steps down to the largest catalog model that fits, and to the small model when RAM is unknown', () => {
    expect(defaultDesktopModelForMemory(12 * GiB)).toEqual({ provider: 'ollama', model: 'granite4.1:8b' })
    expect(defaultDesktopModelForMemory(15 * GiB)).toEqual({ provider: 'ollama', model: 'granite4.1:8b' })
    expect(defaultDesktopModelForMemory(8 * GiB)).toEqual(smallDesktopFallbackModel)
    expect(defaultDesktopModelForMemory(null)).toEqual(smallDesktopFallbackModel)
    expect(defaultDesktopModelForMemory(4 * GiB)).toEqual(smallDesktopFallbackModel)
  })

  it('picks Qwen3.5 4B on an iPad with room, and a smaller MLX model when that does not fit', () => {
    expect(defaultMobileMlxModelIdForDeviceClass('ipad')).toBe('mlx-community/Qwen3.5-2B-4bit')
    expect(defaultMobileMlxModelIdForDeviceClass('ipad', 6 * GiB)).toBe('mlx-community/Qwen3.5-4B-4bit')
    expect(defaultMobileMlxModelIdForDeviceClass('ipad', 2 * GiB)).toBe('mlx-community/Qwen3.5-0.8B-4bit')
    expect(defaultMobileMlxModelIdForDeviceClass('iphone', 6 * GiB)).toBe('mlx-community/Qwen3.5-2B-4bit')
    expect(defaultMobileMlxModelIdForDeviceClass('iphone', 2 * GiB)).toBe('mlx-community/Qwen3.5-0.8B-4bit')
  })

  it('is listed first among the configured models', () => {
    expect(catalogOllamaChatModels[0]).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
  })
})
