// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  mergeAppSettingsWithSessionState,
  sanitizeDurableAppSettings,
  sanitizeSessionState,
  splitAppSettingsByDurability,
  savedSessionWindowOptions,
  startupWindowSessionIdsFromSettings,
} from './appSettingsStorage'

describe('app settings storage policy', () => {
  it('keeps durable preferences separate from volatile session state', () => {
    const mixed = {
      theme: 'dark',
      selectedModel: { provider: 'openai', model: 'gpt-4.1' },
      fontScalePercent: 10,
      transcriptBackend: 'whisper-cpp',
      gitBackupSnoozedUntil: 1780000000000,
      lastFocusedWindowId: 'window_1',
      openWindowSessionIds: ['window_1'],
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: 'vault_1',
          groups: [],
          lastFocusedAt: '2026-06-06T10:00:00.000Z',
        },
      },
    }

    expect(sanitizeDurableAppSettings(mixed)).toEqual({
      theme: 'dark',
      selectedModel: { provider: 'openai', model: 'gpt-4.1' },
      fontScalePercent: 10,
      transcriptBackend: 'whisper-cpp',
      gitBackupSnoozedUntil: 1780000000000,
    })
    expect(sanitizeSessionState(mixed)).toEqual({
      lastFocusedWindowId: 'window_1',
      openWindowSessionIds: ['window_1'],
      windows: mixed.windows,
    })
  })

  it('splits and merges the public app settings shape', () => {
    const split = splitAppSettingsByDurability({
      theme: 'system',
      windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [] } },
    })

    expect(split.durable).toEqual({ theme: 'system' })
    expect(split.session).toEqual({ windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [] } } })
    expect(mergeAppSettingsWithSessionState(split.durable, split.session)).toEqual({
      theme: 'system',
      windows: { window_1: { id: 'window_1', vaultId: 'vault_1', groups: [] } },
    })
  })

  it('uses explicit open window sessions at app startup', () => {
    expect(startupWindowSessionIdsFromSettings({
      openWindowSessionIds: ['window_open'],
      lastFocusedWindowId: 'window_focused',
      windows: {
        window_open: { id: 'window_open', groups: [{ tabs: [{ id: 'task:one' }] }] },
        window_focused: { id: 'window_focused', groups: [{ tabs: [{ id: 'task:two' }] }] },
      },
    })).toEqual(['window_open'])
  })

  it('honors explicitly open empty sessions at startup', () => {
    expect(startupWindowSessionIdsFromSettings({
      openWindowSessionIds: ['window_empty'],
      lastFocusedWindowId: 'window_focused',
      windows: {
        window_empty: { id: 'window_empty', groups: [] },
        window_focused: {
          id: 'window_focused',
          groups: [{ tabs: [{ id: 'task:one', type: 'task', objectId: 'task_one' }] }],
        },
      },
    })).toEqual(['window_empty'])
  })

  it('honors the last focused empty session when there are no open sessions', () => {
    expect(startupWindowSessionIdsFromSettings({
      lastFocusedWindowId: 'window_empty',
      windows: {
        window_empty: { id: 'window_empty', groups: [] },
        window_tabbed: {
          id: 'window_tabbed',
          groups: [{ tabs: [{ id: 'note:one', type: 'note', objectId: 'note_one' }] }],
        },
      },
    })).toEqual(['window_empty'])
  })

  it('ignores stale open window session ids when a saved focused window exists', () => {
    expect(startupWindowSessionIdsFromSettings({
      openWindowSessionIds: ['window_stale'],
      lastFocusedWindowId: 'window_focused',
      windows: {
        window_focused: {
          id: 'window_focused',
          bounds: { x: 20, y: 30, width: 900, height: 700 },
          groups: [],
        },
      },
    })).toEqual(['window_focused'])
  })

  it('falls back to the last focused saved window when open session ids are missing', () => {
    expect(startupWindowSessionIdsFromSettings({
      lastFocusedWindowId: 'window_focused',
      windows: {
        window_focused: {
          id: 'window_focused',
          bounds: { x: 20, y: 30, width: 900, height: 700 },
          groups: [],
        },
      },
    })).toEqual(['window_focused'])
  })

  it('falls back to the first saved window when no last focused session is recorded', () => {
    expect(startupWindowSessionIdsFromSettings({
      windows: {
        window_one: { id: 'window_one', groups: [] },
        window_two: { id: 'window_two', groups: [] },
      },
    })).toEqual(['window_one'])
  })

  it('keeps open session ids when there are no saved window records yet', () => {
    expect(startupWindowSessionIdsFromSettings({
      openWindowSessionIds: ['window_new'],
      windows: {},
    })).toEqual(['window_new'])
  })

  it.each([
    { name: 'the last focused saved session', settings: { lastFocusedWindowId: 'window_focused', windows: { window_focused: { id: 'window_focused', groups: [] } } }, options: { sessionId: 'window_focused' } },
    { name: 'a new session when none is saved', settings: {}, options: {} },
  ])('opens $name when a window opens with none open (SM10)', ({ settings, options }) => {
    expect(savedSessionWindowOptions(settings)).toEqual(options)
  })
})
