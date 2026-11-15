import { describe, expect, it } from 'vitest'
import { writeSettingsCallerSummary } from './settingsIpcDiagnostics'

describe('settings IPC diagnostics', () => {
  it('includes patch keys and renderer call stack when a settings write is rejected', () => {
    const summary = writeSettingsCallerSummary({
      keys: ['theme', 'windows', 'lastFocusedWindowId'],
      stack: [
        'Error: writeAppSettings caller',
        '    at Object.writeAppSettings (preload.ts:192:14)',
        '    at saveBrokenSettings (SettingsPanel.tsx:20:7)',
      ].join('\n'),
    })

    expect(summary).toContain('Patch keys: theme, windows, lastFocusedWindowId')
    expect(summary).toContain('saveBrokenSettings (SettingsPanel.tsx:20:7)')
    expect(summary).not.toContain('Error: writeAppSettings caller')
  })

  it('returns an empty suffix when no caller metadata is available', () => {
    expect(writeSettingsCallerSummary(null)).toBe('')
  })
})
