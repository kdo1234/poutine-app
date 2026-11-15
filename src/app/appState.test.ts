import { describe, expect, it } from 'vitest'
import { generatedSidebarItems } from '../domain/poutineRules'
import { clampFontScalePercent, clampSidebarWidth, defaultFontScaleForDeviceClass, defaultModelForDeviceClass, defaultLayoutDensityForDeviceClass, defaultSidebarWidth, defaultSidebarWidthForLayoutDensity, effectiveFontScale, fontScalePercentFromSettings, isPersistableWorkspacePanel, layoutDensityFromSettings, modelFromSettings, staleSavedModel, ollamaBaseUrlFromSettings, persistedTabLayoutFromSettings, persistableTabLayout, persistableTaskEvalTabs, persistableUtilityPanelTypes, persistableWorkspaceListSections, resolveThemePreference, sidebarAutoWidthFromContent, themeFromSettings, transcriptBackendFromSettings, transcriptOnDeviceOnlyFromSettings } from './appState'
import { normalizeAppSettingsWithVaultIdentity, savedGroupsFromTabLayout, tabLayoutFromSavedGroups, vaultRecordForPath } from '../platform/vaultIdentity'
import { objectKinds } from '../domain/objectKindConfig'
import { objectPanelIdKey, objectPanelObjectId } from '../platform/objectPanelIdentity'
import { at } from '../test/at';

describe('app state defaults', () => {
  it('uses the default sidebar width when no width is persisted', () => {
    expect(defaultSidebarWidth).toBe(240)
    expect(defaultSidebarWidthForLayoutDensity('dense')).toBe(240)
    expect(defaultSidebarWidthForLayoutDensity('medium')).toBe(260)
    expect(defaultSidebarWidthForLayoutDensity('comfy')).toBe(280)
  })

  it('keeps sidebar widths clamped to the supported range', () => {
    expect(clampSidebarWidth(80)).toBe(112)
    expect(clampSidebarWidth(500)).toBe(340)
  })

  it('clamps auto sidebar width by measured content and density max', () => {
    expect(sidebarAutoWidthFromContent(80, 'dense')).toBe(240)
    expect(sidebarAutoWidthFromContent(180, 'dense')).toBe(240)
    expect(sidebarAutoWidthFromContent(250.2, 'dense')).toBe(251)
    expect(sidebarAutoWidthFromContent(420, 'dense')).toBe(320)
    expect(sidebarAutoWidthFromContent(230, 'medium')).toBe(260)
    expect(sidebarAutoWidthFromContent(420, 'medium')).toBe(330)
    expect(sidebarAutoWidthFromContent(500, 'comfy')).toBe(340)
  })

  it('normalizes registered vaults and window sessions', () => {
    const vaultPath = '/tmp/poutine-e2e/VaultA'
    const vault = vaultRecordForPath(vaultPath, '2026-05-25T12:00:00.000Z')
    const groups = savedGroupsFromTabLayout({
      activeWorkspaceTabId: 'list:tasks',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [{ id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' }],
    })
    const settings = normalizeAppSettingsWithVaultIdentity({
      vaults: { [vault.id]: vault },
      lastActiveVaultId: vault.id,
      windows: {
        window_1: {
          id: 'window_1',
          vaultId: vault.id,
          groups,
        },
      },
    }, { windowId: 'window_1', now: '2026-05-25T12:00:00.000Z' })

    expect(settings.lastActiveVaultId).toBe(vault.id)
    expect(settings.vaults[vault.id]).toMatchObject({ id: vault.id, name: 'VaultA', path: vaultPath })
    expect(settings.windows.window_1).toMatchObject({ id: 'window_1', vaultId: vault.id })
    expect(settings.windows.window_1).not.toHaveProperty('sidebarWidth')
    expect(tabLayoutFromSavedGroups(at(settings.windows, 'window_1').groups)?.workspacePanels).toEqual([
      { id: 'list:tasks', vaultId: 'vault_test', type: 'list', section: 'tasks' },
    ])
  })

  it('defaults Apple Speech on-device mode to true unless explicitly user disabled', () => {
    expect(transcriptOnDeviceOnlyFromSettings(true)).toBe(true)
    expect(transcriptOnDeviceOnlyFromSettings(false)).toBe(false)
    expect(transcriptOnDeviceOnlyFromSettings(undefined)).toBe(true)
    expect(transcriptOnDeviceOnlyFromSettings('true')).toBe(true)
  })

  it('defaults appearance to system and resolves against the current system theme', () => {
    expect(themeFromSettings(undefined)).toBe('system')
    expect(themeFromSettings('system')).toBe('system')
    expect(themeFromSettings('light')).toBe('light')
    expect(themeFromSettings('dark')).toBe('dark')
    expect(resolveThemePreference('system', 'dark')).toBe('dark')
    expect(resolveThemePreference('system', 'light')).toBe('light')
    expect(resolveThemePreference('dark', 'light')).toBe('dark')
  })

  it('defaults density by device class and accepts persisted density settings', () => {
    expect(defaultLayoutDensityForDeviceClass('mac')).toBe('dense')
    expect(defaultLayoutDensityForDeviceClass('ipad')).toBe('medium')
    expect(defaultLayoutDensityForDeviceClass('iphone')).toBe('comfy')
    expect(layoutDensityFromSettings(undefined, 'ipad')).toBe('medium')
    expect(layoutDensityFromSettings('dense', 'iphone')).toBe('dense')
    expect(layoutDensityFromSettings('unknown-density', 'mac')).toBe('dense')
  })

  it('defaults and clamps font scaling settings', () => {
    expect(defaultFontScaleForDeviceClass('mac')).toBe(1)
    expect(defaultFontScaleForDeviceClass('ipad')).toBeGreaterThan(defaultFontScaleForDeviceClass('mac'))
    expect(defaultFontScaleForDeviceClass('iphone')).toBeGreaterThan(defaultFontScaleForDeviceClass('ipad'))
    expect(fontScalePercentFromSettings(undefined)).toBe(0)
    expect(clampFontScalePercent(-99)).toBe(-30)
    expect(clampFontScalePercent(99)).toBe(50)
    expect(effectiveFontScale('mac', 10)).toBe(1.1)
    expect(effectiveFontScale('ipad', 0)).toBe(1.08)
    // SM6: the OS text size is the base; the Text Size setting stays an offset on top.
    expect(effectiveFontScale('iphone', 0, 19 / 17)).toBe(Number((1.16 * 19 / 17).toFixed(4)))
    expect(effectiveFontScale('mac', 10, 1.5)).toBe(1.65)
  })

  it('keeps a saved coding agent or Python agent on mac and falls through on a phone or iPad', () => {
    const saved = [
      { provider: 'claude-code', model: 'claude-code' },
      { provider: 'copilot', model: 'copilot' },
      { provider: 'codex', model: 'codex' },
      { provider: 'agent', model: 'poutine-agent-python' },
    ] as const
    for (const model of saved) {
      expect(modelFromSettings(model, 'mac')).toEqual(model)
      expect(modelFromSettings(model, 'iphone')).toEqual(defaultModelForDeviceClass('iphone'))
      expect(modelFromSettings(model, 'ipad')).toEqual(defaultModelForDeviceClass('ipad'))
    }
    expect(modelFromSettings({ provider: 'claude-cli', model: 'claude-code' }, 'mac')).toEqual(defaultModelForDeviceClass('mac'))
  })

  it('resolves a saved API model id the catalog no longer lists to the catalog default, once (AI9)', () => {
    // A curated provider's stale id: the provider's catalog default, and the notice's facts.
    expect(modelFromSettings({ provider: 'anthropic', model: 'claude-sonnet-4-5' }, 'mac')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-6' })
    expect(staleSavedModel({ provider: 'anthropic', model: 'claude-sonnet-4-5' })).toEqual({ saved: 'claude-sonnet-4-5', replacement: { provider: 'anthropic', model: 'claude-sonnet-4-6' } })
    expect(modelFromSettings({ provider: 'openai', model: 'gpt-4o' }, 'mac')).toEqual({ provider: 'openai', model: 'gpt-4.1' })
    // A listed id stays and has no notice; the saved replacement is listed, so the next launch is quiet.
    expect(modelFromSettings({ provider: 'anthropic', model: 'claude-haiku-4-5' }, 'mac')).toEqual({ provider: 'anthropic', model: 'claude-haiku-4-5' })
    expect(staleSavedModel({ provider: 'anthropic', model: 'claude-sonnet-4-6' })).toBeNull()
    // No curated list: an Azure deployment or an OpenAI-compatible endpoint keeps its own id.
    expect(modelFromSettings({ provider: 'azure', model: 'my-deployment' }, 'mac')).toEqual({ provider: 'azure', model: 'my-deployment' })
    expect(modelFromSettings({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://box:4000/v1' }, 'mac')).toEqual({ provider: 'openaiCompatible', model: 'qwen', baseUrl: 'http://box:4000/v1' })
    expect(staleSavedModel({ provider: 'azure', model: 'my-deployment' })).toBeNull()
    expect(staleSavedModel({ provider: 'ollama', model: 'old:1b' })).toBeNull()
  })

  it('preserves saved MLX model selections from app settings', () => {
    expect(modelFromSettings({ provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' })).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3-4B-4bit',
    })
  })

  it('uses an MLX model instead of stale Ollama settings on mobile', () => {
    expect(modelFromSettings({ provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434' }, 'iphone')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-2B-4bit',
    })
    for (const deviceClass of ['iphone', 'ipad'] as const) {
      // A paired Mac's shared model (the encrypted LAN relay) stays selected.
      expect(modelFromSettings({ provider: 'ollama', model: 'gemma4:12b', baseUrl: 'poutine-paired-ollama://mac_alex' }, deviceClass)).toEqual({
        provider: 'ollama',
        model: 'gemma4:12b',
        baseUrl: 'poutine-paired-ollama://mac_alex',
      })
      // A plain-HTTP Ollama address is never used from a phone (decision 8).
      expect(modelFromSettings({ provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://mac.local:11434' }, deviceClass).provider).toBe('mlx')
    }
    expect(modelFromSettings({ provider: 'ollama', model: 'gemma4:12b', baseUrl: 'http://localhost:11434' }, 'iphone')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-2B-4bit',
    })
    expect(modelFromSettings(undefined, 'ipad')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-2B-4bit',
    })
  })

  it('falls back to the device default when a saved MLX id is no longer in the phone catalog', () => {
    // E4 dropped Llama-3.2-1B and Qwen2.5-1.5B; installs that saved them move to the new default.
    expect(modelFromSettings({ provider: 'mlx', model: 'mlx-community/Qwen2.5-1.5B-Instruct-4bit' }, 'iphone')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-2B-4bit',
    })
    expect(modelFromSettings({ provider: 'mlx', model: 'mlx-community/Llama-3.2-1B-Instruct-4bit' }, 'ipad')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3.5-2B-4bit',
    })
    // Ids still in the catalog are kept.
    expect(modelFromSettings({ provider: 'mlx', model: 'mlx-community/Qwen3-4B-4bit' }, 'iphone')).toEqual({
      provider: 'mlx',
      model: 'mlx-community/Qwen3-4B-4bit',
    })
  })

  it('picks the desktop default Ollama model from installed RAM, falling back to a small model', () => {
    const GiB = 1024 ** 3
    // gemma4:12b on every Mac it fits (2026-10 E4 eval), the small model below 16 GB.
    expect(defaultModelForDeviceClass('mac', 64 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(defaultModelForDeviceClass('mac', 48 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(defaultModelForDeviceClass('mac', 36 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(defaultModelForDeviceClass('mac', 24 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(defaultModelForDeviceClass('mac', 16 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    expect(defaultModelForDeviceClass('mac', 8 * GiB)).toEqual({ provider: 'ollama', model: 'granite4.1:3b' })
    // Unknown RAM (no host bridge) must never default to a 20 GB model.
    expect(defaultModelForDeviceClass('mac', null)).toEqual({ provider: 'ollama', model: 'granite4.1:3b' })
    expect(modelFromSettings(undefined, 'mac', 16 * GiB)).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    // An explicit saved selection always wins over the RAM default.
    expect(modelFromSettings({ provider: 'ollama', model: 'qwen3.6:27b' }, 'mac', 8 * GiB)).toEqual({ provider: 'ollama', model: 'qwen3.6:27b' })
  })

  it('reads installed RAM from the desktop host bridge for the default model', () => {
    const GiB = 1024 ** 3
    Object.defineProperty(window, 'poutine', { configurable: true, value: { systemMemoryBytes: () => 16 * GiB } })
    try {
      expect(defaultModelForDeviceClass('mac')).toEqual({ provider: 'ollama', model: 'gemma4:12b' })
    } finally {
      Reflect.deleteProperty(window, 'poutine')
    }
    expect(defaultModelForDeviceClass('mac')).toEqual({ provider: 'ollama', model: 'granite4.1:3b' })
  })

  it('picks the mobile default MLX model from available memory, with the small model when memory is unknown', () => {
    const GiB = 1024 ** 3
    expect(defaultModelForDeviceClass('iphone')).toEqual({ provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' })
    expect(defaultModelForDeviceClass('ipad')).toEqual({ provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' })
    expect(defaultModelForDeviceClass('ipad', null, 6 * GiB)).toEqual({ provider: 'mlx', model: 'mlx-community/Qwen3.5-4B-4bit' })
    expect(defaultModelForDeviceClass('iphone', null, 6 * GiB)).toEqual({ provider: 'mlx', model: 'mlx-community/Qwen3.5-2B-4bit' })
    expect(defaultModelForDeviceClass('ipad', null, 2 * GiB)).toEqual({ provider: 'mlx', model: 'mlx-community/Qwen3.5-0.8B-4bit' })
  })

  it('normalizes the local Ollama base URL from app settings', () => {
    expect(ollamaBaseUrlFromSettings(undefined)).toBe('http://localhost:11434')
    expect(ollamaBaseUrlFromSettings(' http://ollama.test:11434/ ')).toBe('http://ollama.test:11434')
  })

  it('treats the historical default Ollama base URL as inherited local app settings', () => {
    expect(modelFromSettings({ provider: 'ollama', model: 'qwen3.6:27b', baseUrl: 'http://localhost:11434/' })).toEqual({
      provider: 'ollama',
      model: 'qwen3.6:27b',
    })
    expect(modelFromSettings({ provider: 'ollama', model: 'custom:latest', baseUrl: 'http://ollama.test:11434/' })).toEqual({
      provider: 'ollama',
      model: 'custom:latest',
      baseUrl: 'http://ollama.test:11434',
    })
  })

  it('preserves Apple Speech as the native mobile transcript backend', () => {
    expect(transcriptBackendFromSettings('apple-speech')).toBe('apple-speech')
    expect(transcriptBackendFromSettings('whisper-cpp')).toBe('whisper-cpp')
    // E2: Apple SpeechAnalyzer (Mac speech helper) is the Mac default; MLX
    // Whisper / whisper.cpp stay optional engines chosen explicitly.
    expect(transcriptBackendFromSettings('unknown')).toBe('apple-speech')
    expect(transcriptBackendFromSettings(undefined)).toBe('apple-speech')
    expect(transcriptBackendFromSettings('mlx-whisper')).toBe('mlx-whisper')
    expect(transcriptBackendFromSettings('distil-whisper')).toBe('distil-whisper')
    expect(transcriptBackendFromSettings('canary')).toBe('canary')
    expect(transcriptBackendFromSettings('granite-speech')).toBe('granite-speech')
    expect(transcriptBackendFromSettings('mlx-whisper', 'ipad')).toBe('apple-speech')
    expect(transcriptBackendFromSettings('whisper-cpp', 'iphone')).toBe('apple-speech')
    expect(transcriptBackendFromSettings('distil-whisper', 'iphone')).toBe('apple-speech')
    expect(transcriptBackendFromSettings('canary', 'ipad')).toBe('apple-speech')
    expect(transcriptBackendFromSettings('granite-speech', 'iphone')).toBe('apple-speech')
  })

  it('drops stale tab layout ids that no longer point at persisted panels', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'missing',
      activeRightWorkspaceTabIds: ['task:task_abc12345', 'missing'],
      rightWorkspaceTabGroups: [['missing'], ['task:task_abc12345', 'ghost']],
      workspaceGroupShares: [30, 70],
      workspacePanels: [
        { id: 'task:task_abc12345', type: 'task', taskId: 'task_abc12345' },
      ],
    })

    expect(layout).toMatchObject({
      activeWorkspaceTabId: 'task:task_abc12345',
      activeRightWorkspaceTabIds: ['task:task_abc12345'],
      rightWorkspaceTabGroups: [['task:task_abc12345']],
    })
    expect(layout?.workspaceGroupShares).toBeUndefined()
  })

  it('keeps valid persisted workspace group shares with restored tab layouts', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: '',
      activeRightWorkspaceTabIds: ['list:tasks', 'list:people'],
      rightWorkspaceTabGroups: [['list:tasks'], ['list:people']],
      workspaceGroupShares: [35, 65],
      workspacePanels: [
        { id: 'list:tasks', type: 'list', section: 'tasks' },
        { id: 'list:people', type: 'list', section: 'people' },
      ],
    })

    expect(layout?.workspaceGroupShares).toEqual([35, 65])
  })

  it('keeps additional instances of list panels in restored tab layouts', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'list:tasks:2',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'list:tasks', type: 'list', section: 'tasks' },
        { id: 'list:tasks:2', type: 'list', section: 'tasks' },
      ],
    })

    expect(layout?.activeWorkspaceTabId).toBe('list:tasks:2')
    expect(layout?.workspacePanels.map((panel) => panel.id)).toEqual(['list:tasks', 'list:tasks:2'])
  })

  it('keeps paper list and paper object panels in restored tab layouts', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'paper:paper_abc12345',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'list:papers', type: 'list', section: 'papers' },
        { id: 'paper:paper_abc12345', type: 'paper', paperId: 'paper_abc12345' },
      ],
    })

    expect(layout?.workspacePanels.map((panel) => panel.id)).toEqual(['list:papers', 'paper:paper_abc12345'])
  })

  it('validates persisted object panels through mechanical object id keys', () => {
    for (const kind of objectKinds) {
      const panel = {
        id: `${kind}:${kind}_object_1`,
        type: kind,
        [objectPanelIdKey(kind)]: `${kind}_object_1`,
      }
      const invalidPanel = {
        id: `${kind}:missing`,
        type: kind,
      }
      // A tab naming its object by anything but an id of its kind (a name, another kind's id).
      const nameKeyedPanel = {
        id: `${kind}:Website Redesign`,
        type: kind,
        [objectPanelIdKey(kind)]: 'Website Redesign',
      }

      expect(isPersistableWorkspacePanel(panel)).toBe(true)
      expect(isPersistableWorkspacePanel(invalidPanel)).toBe(false)
      expect(isPersistableWorkspacePanel(nameKeyedPanel)).toBe(false)
    }
  })

  it('drops a project tab saved by the project name instead of resolving the name (PROD-2: session state is not vault data)', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'project:Website',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'list:projects', type: 'list', section: 'projects' },
        // The May 2026 name-keyed shape, and a name in the id field: neither is opened as a project.
        { id: 'project:Website', type: 'project', name: 'Website' },
        { id: 'project:Website Redesign', type: 'project', projectId: 'Website Redesign' },
        { id: 'project:project_website', type: 'project', projectId: 'project_website' },
      ],
    })

    expect(layout?.workspacePanels.map((panel) => panel.id)).toEqual(['list:projects', 'project:project_website'])
    expect(layout?.activeWorkspaceTabId).toBe('list:projects')
  })

  it('keeps the search list panel in restored tab layouts', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'list:search',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'list:search', type: 'list', section: 'search' },
      ],
    })

    expect(layout?.activeWorkspaceTabId).toBe('list:search')
    expect(layout?.workspacePanels.map((panel) => panel.id)).toEqual(['list:search'])
  })

  it('does not restore the welcome fallback as a persisted tab', () => {
    const layout = persistedTabLayoutFromSettings({
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [
        { id: 'welcome', type: 'welcome' },
      ],
    })

    expect(layout).toBeNull()
  })

  it('derives persistable list sections from the generated navigation registry', () => {
    const generatedSections = generatedSidebarItems
      .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'objectList' }> => item.kind === 'objectList' && item.showInSidebar)
      .map((item) => item.section)

    expect(persistableWorkspaceListSections()).toEqual(generatedSections)
  })

  it('derives persistable utility and eval panels from the generated navigation registry', () => {
    const generatedUtilityViews = generatedSidebarItems
      .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'utility' | 'eval' }> => item.kind === 'utility')
      .map((item) => item.view)
    const generatedEvalViews = generatedSidebarItems
      .filter((item): item is Extract<typeof generatedSidebarItems[number], { kind: 'utility' | 'eval' }> => item.kind === 'eval')
      .map((item) => item.view)

    expect(persistableUtilityPanelTypes()).toEqual(['tabs', ...generatedUtilityViews])
    expect(persistableTaskEvalTabs()).toEqual(['test-gen', ...generatedEvalViews])
  })
})

describe('session restore of object tabs', () => {
  it('restores an object tab only when its panel id is its kind and object id', () => {
    expect(isPersistableWorkspacePanel({ id: 'task:task_abc', vaultId: 'vault_a', type: 'task', taskId: 'task_abc' })).toBe(true)
    expect(isPersistableWorkspacePanel({ id: 'task:task_other', vaultId: 'vault_a', type: 'task', taskId: 'task_abc' })).toBe(false)
    expect(isPersistableWorkspacePanel({ id: 'note:task_abc', vaultId: 'vault_a', type: 'task', taskId: 'task_abc' })).toBe(false)
  })

  it('never saves the tab of an object that is not in the vault yet (a "New project" whose draft is not saved)', () => {
    const layout = {
      activeWorkspaceTabId: 'project:project_provisional',
      activeRightWorkspaceTabIds: ['project:project_provisional_r'],
      rightWorkspaceTabGroups: [['task:task_saved', 'project:project_provisional_r']],
      workspacePanels: [
        { id: 'project:project_saved', vaultId: 'vault_a', type: 'project' as const, projectId: 'project_saved' },
        { id: 'project:project_provisional', vaultId: 'vault_a', type: 'project' as const, projectId: 'project_provisional' },
        { id: 'task:task_saved', vaultId: 'vault_a', type: 'task' as const, taskId: 'task_saved' },
        { id: 'project:project_provisional_r', vaultId: 'vault_a', type: 'project' as const, projectId: 'project_provisional_r' },
      ],
    }
    const unsaved = new Set(['project_provisional', 'project_provisional_r'])

    expect(persistableTabLayout(layout, (panel) => unsaved.has(objectPanelObjectId(panel) ?? ''))).toEqual({
      activeWorkspaceTabId: 'project:project_saved',
      activeRightWorkspaceTabIds: ['task:task_saved'],
      rightWorkspaceTabGroups: [['task:task_saved']],
      workspacePanels: [layout.workspacePanels[0], layout.workspacePanels[2]],
    })
  })

  it('does not save or restore the line Show in note marked', () => {
    const note = { id: 'note:note_one', vaultId: 'vault_a', type: 'note' as const, noteId: 'note_one', highlightLine: 3 }
    const layout = {
      activeWorkspaceTabId: 'note:note_one',
      activeRightWorkspaceTabIds: [],
      rightWorkspaceTabGroups: [],
      workspacePanels: [note],
    }
    const saved = persistableTabLayout(layout, () => false)
    expect(saved.workspacePanels).toEqual([{ id: 'note:note_one', vaultId: 'vault_a', type: 'note', noteId: 'note_one' }])
    expect(persistedTabLayoutFromSettings(layout)?.workspacePanels).toEqual(saved.workspacePanels)
  })

  it('keeps each saved group on its side when every left tab was dropped', () => {
    const layout = {
      activeWorkspaceTabId: 'welcome',
      activeRightWorkspaceTabIds: ['task:task_r'],
      rightWorkspaceTabGroups: [['task:task_r']],
      workspacePanels: [
        { id: 'welcome', vaultId: 'vault_a', type: 'welcome' as const },
        { id: 'task:task_r', vaultId: 'vault_a', type: 'task' as const, taskId: 'task_r' },
      ],
    }

    const restored = tabLayoutFromSavedGroups(savedGroupsFromTabLayout(layout), 'vault_a')

    expect(restored).toMatchObject({ rightWorkspaceTabGroups: [['task:task_r']], activeRightWorkspaceTabIds: ['task:task_r'] })
  })
})
