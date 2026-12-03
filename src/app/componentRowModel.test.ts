import { describe, expect, it } from 'vitest'
import type { ComponentRow, ComponentsPaneStatus } from '../platform/componentPlatformTypes'
import { paneComponentStatuses } from './componentRowModel'

const row = (id: string): ComponentRow => ({ id, state: { state: 'installed' } }) as unknown as ComponentRow
const pane = (ids: string[]): ComponentsPaneStatus => ({ rows: ids.map(row), queue: { waiting: [] }, running: {}, checkedAt: '2026-01-01T00:00:00Z' })

describe('paneComponentStatuses', () => {
  it('lists MLX chat only when the device offers an MLX row', () => {
    expect(paneComponentStatuses(pane(['ollama-app']), {}).map((s) => s.id)).toEqual(['ollama', 'sync', 'lan'])
    expect(paneComponentStatuses(pane(['ollama-app', 'mlx-lm']), {}).map((s) => s.id)).toEqual(['ollama', 'mlx', 'sync', 'lan'])
  })
})
