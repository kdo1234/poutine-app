import { describe, expect, it } from 'vitest'
import { loadingEllipsis } from './84-loading-ellipsis.mjs'

describe('loading ellipsis codemod', () => {
  it('turns three-dot loading copy into one ellipsis and leaves other dots', () => {
    const source = [
      "export const readModelListLoadingLabel = 'Loading...'",
      'return `Loading ${label} file...`',
      "label: 'Loading history...'",
      'const spread = { ...sources }',
      "const note = 'Check access...'",
    ].join('\n')
    expect(loadingEllipsis(source)).toBe([
      "export const readModelListLoadingLabel = 'Loading…'",
      'return `Loading ${label} file…`',
      "label: 'Loading history…'",
      'const spread = { ...sources }',
      "const note = 'Check access...'",
    ].join('\n'))
  })
})
