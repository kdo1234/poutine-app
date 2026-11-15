// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import weightsLock from '../../components/locks/huggingface-weights.lock.json' with { type: 'json' }
import { aiTitlesNeedModelHint } from '../domain/deviceEditorModel'
import { defaultMobileMlxModelId, mlxModelCatalog } from './appConfig'
import { at } from '../test/at';

// The iPhone MLX list lives twice: MobileModelCatalog.bundledModels (Swift, what
// the native plugin lists/validates) and mlxModelCatalog (TS, what the renderer
// shows before the plugin answers and what the desktop mlx_lm bridge offers).
// They must never drift apart.
const swiftCatalogPath = resolve(__dirname, '../../ios/PoutineMobileCore/Sources/PoutineMobileCore/MobileModelCatalog.swift')
const swiftSource = readFileSync(swiftCatalogPath, 'utf8')
// The list and the default id are generated from the catalog JSON (scripts/generate-mobile-model-catalog.mjs).
const swiftGeneratedSource = readFileSync(swiftCatalogPath.replace('.swift', '.generated.swift'), 'utf8')

function swiftBundledModelIds(): string[] {
  const block = swiftGeneratedSource.match(/bundledModels:\s*\[MobileLLMModel\]\s*=\s*\[([\s\S]*?)\n\s*\]/)
  if (!block) throw new Error('MobileModelCatalog.bundledModels not found in MobileModelCatalog.swift')
  return [...at(block, 1).matchAll(/MobileLLMModel\(id:\s*"([^"]+)"/g)].map((match) => at(match, 1))
}

function swiftBundledModelRevisions(): Array<[string, string]> {
  return [...swiftGeneratedSource.matchAll(/MobileLLMModel\(id:\s*"([^"]+)",\s*revision:\s*"([^"]+)"/g)].map((match) => [at(match, 1), at(match, 2)])
}

function swiftDefaultModelId(): string {
  const match = swiftGeneratedSource.match(/static let defaultModelId\s*=\s*"([^"]+)"/)
  if (!match) throw new Error('MobileModelCatalog.defaultModelId not found in MobileModelCatalog.swift')
  return at(match, 1)
}

describe('iPhone MLX model catalog — Swift ↔ TS parity', () => {
  it('lists the same model ids in the same order', () => {
    expect(mlxModelCatalog.map((model) => model.id)).toEqual(swiftBundledModelIds())
  })

  it('pins every model to a 40-hex commit that is the weights lock\'s pin for the same repo (DL6)', () => {
    const lockRevisions = new Map(weightsLock.sets.map((set) => [set.repo, set.revision]))
    const pins = swiftBundledModelRevisions()
    expect(pins.map(([id]) => id)).toEqual(swiftBundledModelIds())
    for (const [id, revision] of pins) {
      expect(revision, id).toMatch(/^[0-9a-f]{40}$/u)
      expect(lockRevisions.get(id), id).toBe(revision)
    }
  })

  it('uses the same default model', () => {
    expect(defaultMobileMlxModelId).toBe(swiftDefaultModelId())
    expect(mlxModelCatalog.map((model) => model.id)).toContain(defaultMobileMlxModelId)
  })

  it('keeps the no-model title hint the iOS chat shows when a Mac harness has no device model', () => {
    expect(swiftSource).toContain(`paperNormalizationNeedsModelHint = "${aiTitlesNeedModelHint}"`)
  })

  it('derives display names the way MobileLLMModel.defaultDisplayName does', () => {
    for (const model of mlxModelCatalog) expect(model.displayName).toBe(model.id.replace('mlx-community/', ''))
  })

  it('carries the 2026-09 open-weight refresh (Gemma 4, Qwen3.5) and no 9B sizes', () => {
    const ids = mlxModelCatalog.map((model) => model.id)
    for (const id of [
      'mlx-community/gemma-4-e2b-it-4bit',
      'mlx-community/gemma-4-e4b-it-4bit',
      'mlx-community/Qwen3.5-2B-4bit',
      'mlx-community/Qwen3.5-4B-4bit',
      'mlx-community/Qwen3.5-0.8B-4bit',
      'mlx-community/Qwen3-4B-4bit',
      'mlx-community/gemma-3n-E4B-it-lm-4bit',
    ]) expect(ids).toContain(id)
    expect(ids.some((id) => /\b9B\b/i.test(id))).toBe(false)
  })

  it('does not list the Gemma 4 "qat-mobile" conversions the MLXLLM loader cannot read', () => {
    // Their custom "gemma" quantization (2-bit layers, embedding_quantized/_scale
    // tensors) fails in mlx-swift-lm 3.31.4: keyNotFound embed_tokens.weight (E2B),
    // mismatched lm_head shape (E4B). Measured against mlx-swift-lm 3.31.4.
    expect(mlxModelCatalog.some((model) => model.id.includes('qat-mobile'))).toBe(false)
  })
})
