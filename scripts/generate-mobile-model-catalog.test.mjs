import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { emitMobileModelCatalog } from './generate-mobile-model-catalog.mjs'

const catalog = JSON.parse(fs.readFileSync('src/config/onDeviceModelCatalog.json', 'utf8'))
const lock = JSON.parse(fs.readFileSync('components/locks/huggingface-weights.lock.json', 'utf8'))

describe('generate-mobile-model-catalog', () => {
  it('lists every mlx-swift row at its lock pin and the catalog default', () => {
    const text = emitMobileModelCatalog(catalog, lock)
    expect(text).toContain(`defaultModelId = "${catalog.roles.mobileDefault}"`)
    const rows = catalog.models.filter((entry) => entry.kind === 'llm' && entry.runtime === 'mlx-swift')
    expect([...text.matchAll(/MobileLLMModel\(id: "([^"]+)"/gu)].map((match) => match[1])).toEqual(rows.map((entry) => entry.id))
  })

  it('refuses a model the weights lock does not pin, and a default that is not a row', () => {
    expect(() => emitMobileModelCatalog(catalog, { sets: [] })).toThrow(/no 40-hex pin/u)
    expect(() => emitMobileModelCatalog({ ...catalog, roles: { ...catalog.roles, mobileDefault: 'nope' } }, lock)).toThrow(/not an mlx-swift row/u)
  })
})
