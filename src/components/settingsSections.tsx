import type { ReactNode } from 'react'
import { settingsSections } from '../domain/settings/settingsTable'
import { TableSettingsSection, type ShellSettingBindings } from './TableSettingsSection'

export const settingsGroupIds = ['vault', 'ai', 'integrations', 'recovery', 'appearance', 'profile', 'security'] as const
export type SettingsGroupId = (typeof settingsGroupIds)[number]

/** No section JSX is inline in SettingsPanel. Kept so a later section cannot be added there by accident. */
export const inlineSectionIds = [] as const

/** What a section's condition and body may use. SettingsPanel builds it once per render. */
export type SettingsSectionContext = {
  mobileBuild: boolean
  workspaceReady: boolean
  hasMountedVaults: boolean
  lanSync: boolean
  /** Apple Vision text recognition. Off where the capability row says so. */
  recognizeImageText: boolean
  securityShown: boolean
  shellBindings: ShellSettingBindings
  /** Each section body, closed over the panel's props. */
  components: Record<ComponentSectionId, () => ReactNode>
}

export const componentSectionIds = [
  'mountedVaults', 'onDeviceModels', 'browserHistoryTool', 'runMcpServers', 'browserClipperPairing', 'peopleDirectory',
  'backgroundSync', 'lanOllama', 'apiKeys', 'agentRuntime', 'codingAgents', 'components', 'agentRunLog', 'trackerMirror', 'homeArrival',
  'notifications', 'permissionStates', 'learnFeedback', 'acknowledgements',
  'vault', 'backups', 'model', 'modelManager', 'semanticSearch', 'textRecognition', 'componentsPane', 'recoveryCenter',
  'viewState', 'currentUser', 'systemPrompt', 'officialExtractor', 'transcript', 'security',
] as const
type ComponentSectionId = (typeof componentSectionIds)[number]

export type SettingsSectionRegistration = {
  id: string
  group: SettingsGroupId
  order: number
  shown: (context: SettingsSectionContext) => boolean
  render: (context: SettingsSectionContext) => ReactNode
}

const always = (_context: SettingsSectionContext) => true
const desktop = (context: SettingsSectionContext) => !context.mobileBuild
const desktopWithVault = (context: SettingsSectionContext) => !context.mobileBuild && context.workspaceReady
const mobile = (context: SettingsSectionContext) => context.mobileBuild

const component = (id: ComponentSectionId, group: SettingsGroupId, order: number, shown = always): SettingsSectionRegistration =>
  ({ id, group, order, shown, render: (context) => context.components[id]() })

/** Every section that is not drawn from the settings table, in its group, by order. Table sections (settings/appearance.settings.toml) have orders 10 to 50 in the appearance group. */
export const customSettingsSections: readonly SettingsSectionRegistration[] = [
  component('vault', 'vault', 10),
  component('mountedVaults', 'vault', 20, (context) => context.hasMountedVaults && context.workspaceReady),
  component('backups', 'vault', 30),
  component('model', 'ai', 10, desktop),
  component('modelManager', 'ai', 20, desktop),
  component('semanticSearch', 'ai', 30, desktop),
  component('onDeviceModels', 'ai', 40, desktop),
  component('codingAgents', 'ai', 50, desktop),
  component('textRecognition', 'ai', 60, (context) => !context.mobileBuild && context.recognizeImageText),
  component('browserHistoryTool', 'integrations', 10, desktop),
  component('runMcpServers', 'integrations', 20, desktop),
  component('browserClipperPairing', 'integrations', 30, desktop),
  component('peopleDirectory', 'integrations', 40),
  component('backgroundSync', 'integrations', 50, desktop),
  component('lanOllama', 'integrations', 60, mobile),
  component('apiKeys', 'integrations', 70),
  component('agentRuntime', 'integrations', 80, desktop),
  component('components', 'integrations', 90, desktop),
  component('agentRunLog', 'integrations', 100, desktopWithVault),
  component('trackerMirror', 'integrations', 110, desktopWithVault),
  component('homeArrival', 'integrations', 120, (context) => context.mobileBuild && context.lanSync),
  component('componentsPane', 'integrations', 130, mobile),
  component('recoveryCenter', 'recovery', 10),
  component('notifications', 'appearance', 60),
  component('permissionStates', 'appearance', 70),
  component('learnFeedback', 'appearance', 80),
  component('viewState', 'appearance', 90),
  component('currentUser', 'profile', 10),
  component('systemPrompt', 'profile', 20),
  component('officialExtractor', 'profile', 30),
  component('transcript', 'profile', 40),
  component('security', 'security', 10, (context) => context.securityShown),
  component('acknowledgements', 'security', 20),
]

const tableSections: readonly SettingsSectionRegistration[] = settingsSections.map((section) => ({
  id: section.id,
  group: section.group as SettingsGroupId,
  order: section.order,
  shown: (context) => {
    const onPlatform = section.platforms.length === 0 || section.platforms.some((platform) => (platform === 'desktop') !== context.mobileBuild)
    if (!onPlatform) return false
    // Sharing is the encrypted LAN sync link. A desktop row still includes Windows (PORT-1); the control hides where LAN sync is off.
    if (section.id === 'ollamaShare') return context.lanSync
    return true
  },
  render: (context) => <TableSettingsSection id={section.id} bindings={context.shellBindings} />,
}))

/** The sections of `group` that are shown, by order: [id, node] pairs, so a caller keys the nodes by id. */
export function sectionsOfGroup(group: SettingsGroupId, context: SettingsSectionContext, extra: readonly SettingsSectionRegistration[] = []): { id: string; node: ReactNode }[] {
  return [...tableSections, ...customSettingsSections, ...extra]
    .filter((section) => section.group === group && section.shown(context))
    .sort((left, right) => left.order - right.order)
    .map((section) => ({ id: section.id, node: section.render(context) }))
}

/** Every registered id, for the tests. */
export function allSettingsSectionIds(): string[] {
  return [...tableSections, ...customSettingsSections].map((section) => section.id)
}
