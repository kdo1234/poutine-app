import { writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { describeOptIn } from '../test/skipPolicy'
import { mlxDownloadActionLabel } from './mlxModelState'
import { onDeviceModelCatalog, onDeviceModelRows } from './onDeviceModels'

// The live MLX download (LiveMLXDownloadTests.swift) passes the state it
// published after cancelling. Skipped unless that run set both variables, so
// `vitest run` stays offline.
const observed = process.env.POUTINE_LIVE_MLX_OBSERVED_STATE ?? ''
const live = process.env.POUTINE_LIVE_MLX === '1' && observed.length > 0
const modelId = 'mlx-community/Qwen3.5-0.8B-4bit'

describeOptIn(live, 'set POUTINE_LIVE_MLX=1 and POUTINE_LIVE_MLX_OBSERVED_STATE (the live MLX download test LiveMLXDownloadTests.swift does)')('DS4-12 live MLX download button', () => {
  it('shows Download for the state published after cancel', () => {
    expect(observed).toBe('notInstalled')
    expect(mlxDownloadActionLabel(observed)).toBe('Download')
    const rows = onDeviceModelRows({
      catalog: onDeviceModelCatalog(),
      memory: { platform: 'ios', availableBytes: 4 * 1024 ** 3 },
      mlx: [{ id: modelId, state: observed }],
    })
    const row = rows.find((item) => item.entry.id === modelId)
    expect(row?.actions.download).toBe(true)
    expect(row?.actions.cancel).toBe(false)
    expect(row?.status).toBe('notInstalled')
    expect(row?.statusLabel).toBe('Not downloaded')
    const out = process.env.POUTINE_LIVE_MLX_BUTTON_OUT
    if (out) writeFileSync(out, 'Download\n')
  })
})
