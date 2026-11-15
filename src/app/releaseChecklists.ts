/** Release, accessibility and visual baseline checklists, and the Recovery Center actions. Split out of the former macIntegration.ts. */

export const visualBaselineScenarios = [
  'panel-width-wrapping-light',
  'panel-width-wrapping-dark',
  'chat-composer-queue-light',
  'task-list-density-dark',
  'markdown-editor-popovers-light',
  'mobile-phone-single-stack',
] as const

export const accessibilityChecklist = [
  'keyboard-only navigation reaches every action button, menu, picker, and list row',
  'VoiceOver labels exist for icon-only controls and object reference links',
  'focus indicators are visible in light and dark themes',
  'contrast meets WCAG AA for text, pills, disabled controls, and diffs',
  'reduced motion disables nonessential animation',
  'touch targets are at least 44px on mobile and tablet shells',
] as const

export const recoveryCenterActions = [
  { label: 'Rebuild Index', commandId: 'sync.reindex' as const },
  { label: 'Export Diagnostics', commandId: 'file.exportDiagnostics' as const },
  { label: 'Restart Ollama', commandId: 'sync.restartOllama' as const },
] as const

export const installerReleaseChecklist = [
  'Developer ID signing identity configured',
  'hardened runtime enabled',
  'notarization credentials available',
  'auto-update provider configured',
  'diagnostic export included in release builds',
] as const
