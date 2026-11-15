/**
 * browser:* rows of the IPC channel table. ipcComposition.ts spreads them into the
 * table main and the preload import at runtime.
 */
import type { BrowserFindResult, BrowserHistoryRow, BrowserNavigateResult, BrowserPanelCommandResult, BrowserPanelHostState } from './browserPanelTypes'
import { invoke, v } from './ipcContract'

export const browserIpcChannels = {
  // browser
  'browser:ensure': invoke<BrowserPanelHostState | null>()(v.string, v.optional(v.string)),
  'browser:navigate': invoke<BrowserNavigateResult>()(v.string, v.string),
  'browser:go-back': invoke<BrowserPanelCommandResult>()(v.string),
  'browser:go-forward': invoke<BrowserPanelCommandResult>()(v.string),
  'browser:reload': invoke<BrowserPanelCommandResult>()(v.string),
  'browser:find': invoke<BrowserFindResult>()(v.string, v.string, v.boolean),
  'browser:stop-find': invoke<BrowserPanelCommandResult>()(v.string),
  'browser:stop': invoke<BrowserPanelCommandResult>()(v.string),
  'browser:set-bounds': invoke<BrowserPanelCommandResult>()(v.string, v.shape<{ x: number; y: number; width: number; height: number }>()({ x: v.number, y: v.number, width: v.number, height: v.number })),
  'browser:set-visible': invoke<BrowserPanelCommandResult>()(v.string, v.boolean),
  'browser:destroy': invoke<{ ok: true }>()(v.string),
  'browser:clip': invoke<{ ok: true; sourceId?: string; noteId?: string; reclipped?: true }>()(v.string, v.optional(v.shape<{ vaultId?: string }>()({ vaultId: v.optional(v.string) }))),
  'browser:history-search': invoke<{ ok: true; rows: BrowserHistoryRow[] } | { ok: false; reason: 'consent-required' }>()(v.string, v.optional(v.number)),
  'browser:history-clear': invoke<{ ok: true }>()(),
} as const
