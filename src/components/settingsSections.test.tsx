import { describe, expect, it } from 'vitest'
import { settingsPanelMeta } from '../app/panelMeta'
import { settingsSections } from '../domain/settings/settingsTable'
import {
  allSettingsSectionIds,
  componentSectionIds,
  customSettingsSections,
  inlineSectionIds,
  sectionsOfGroup,
  settingsGroupIds,
  type SettingsGroupId,
  type SettingsSectionContext,
  type SettingsSectionRegistration,
} from './settingsSections'

function bodies<Id extends string>(ids: readonly Id[]): Record<Id, () => null> {
  return Object.fromEntries(ids.map((id) => [id, () => null])) as Record<Id, () => null>
}

function context(overrides: Partial<SettingsSectionContext> = {}): SettingsSectionContext {
  return {
    mobileBuild: false,
    workspaceReady: true,
    hasMountedVaults: true,
    lanSync: false,
    recognizeImageText: true,
    securityShown: true,
    components: bodies(componentSectionIds),
    shellBindings: {},
    ...overrides,
  }
}

function idsOf(group: SettingsGroupId, value: SettingsSectionContext = context()) {
  return sectionsOfGroup(group, value).map((section) => section.id)
}

const desktopIds = {
  vault: ['vault', 'mountedVaults', 'backups'],
  ai: ['model', 'modelManager', 'semanticSearch', 'onDeviceModels', 'codingAgents', 'textRecognition'],
  integrations: [
    'browserHistoryTool', 'runMcpServers', 'browserClipperPairing', 'peopleDirectory', 'backgroundSync',
    'apiKeys', 'agentRuntime', 'components', 'agentRunLog', 'trackerMirror',
  ],
  recovery: ['recoveryCenter'],
  appearance: ['theme', 'density', 'textSize', 'undoNotices', 'datesAndLearn', 'notifications', 'permissionStates', 'learnFeedback', 'viewState'],
  profile: ['currentUser', 'systemPrompt', 'officialExtractor', 'transcript'],
  security: ['security', 'acknowledgements'],
}

const mobileIds = {
  vault: ['vault', 'mountedVaults', 'backups'],
  ai: [],
  integrations: ['peopleDirectory', 'lanOllama', 'apiKeys', 'homeArrival', 'componentsPane'],
  recovery: ['recoveryCenter'],
  appearance: desktopIds.appearance,
  profile: desktopIds.profile,
  security: ['security', 'acknowledgements'],
}

describe('settings sections', () => {
  it('ids are unique', () => {
    const ids = allSettingsSectionIds()
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('group ids match settingsPanelMeta.groups', () => {
    expect(Object.keys(settingsPanelMeta.groups)).toEqual([...settingsGroupIds])
  })

  it('orders never repeat inside a group', () => {
    for (const group of settingsGroupIds) {
      const orders = [
        ...settingsSections.filter((section) => section.group === group).map((section) => section.order),
        ...customSettingsSections.filter((section) => section.group === group).map((section) => section.order),
      ]
      expect(orders.filter((order, index) => orders.indexOf(order) !== index)).toEqual([])
    }
  })

  it('inline ids are empty and every component id has a registration', () => {
    const ids = allSettingsSectionIds()
    expect([...inlineSectionIds]).toEqual([])
    expect(componentSectionIds.filter((id) => !ids.includes(id))).toEqual([])
    expect(customSettingsSections.map((section) => section.id).sort()).toEqual([...componentSectionIds].sort())
  })

  it('desktop context lists exactly', () => {
    const value = context()
    for (const group of settingsGroupIds) expect(idsOf(group, value)).toEqual(desktopIds[group])
  })

  it('mobile context lists exactly', () => {
    const value = context({ mobileBuild: true, lanSync: true })
    for (const group of settingsGroupIds) expect(idsOf(group, value)).toEqual(mobileIds[group])
  })

  it('shows Ollama sharing only while LAN sync is on, and text recognition only while this device reads pages', () => {
    expect(idsOf('ai')).not.toContain('ollamaShare')
    expect(idsOf('ai', context({ lanSync: true }))).toContain('ollamaShare')
    expect(idsOf('ai', context({ recognizeImageText: false }))).not.toContain('textRecognition')
  })

  it('a table section is placed by its order among the custom ones', () => {
    expect(idsOf('appearance')).toEqual(desktopIds.appearance)
  })

  it('sectionsOfGroup puts an extra registration at its order', () => {
    const extra: SettingsSectionRegistration = {
      id: 'between',
      group: 'appearance',
      order: 15,
      shown: () => true,
      render: () => null,
    }
    expect(sectionsOfGroup('appearance', context(), [extra]).map((section) => section.id)).toEqual([
      'theme', 'between', 'density', 'textSize', 'undoNotices', 'datesAndLearn', 'notifications', 'permissionStates', 'learnFeedback', 'viewState',
    ])
  })
})
