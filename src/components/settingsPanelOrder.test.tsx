import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatedPlatformCapabilities } from '../domain/poutineRules'
import { SettingsPanel } from './SettingsPanel'
import { baseProps } from './settingsPanelTestProps'
import { componentSectionIds, sectionsOfGroup, type SettingsSectionContext } from './settingsSections'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Group heading, then the h2 texts of that group's outermost settings sections, in DOM order. */
function collectedOrder(): [string, string[]][] {
  return screen.getAllByRole('group', { hidden: true })
    .filter((group) => group.hasAttribute('data-settings-group'))
    .map((group) => {
      const title = within(group).getAllByRole('heading', { level: 2, hidden: true })[0]?.textContent?.trim() ?? ''
      const sections = [...group.querySelectorAll<HTMLElement>('.settings-section')]
        .filter((section) => !section.parentElement?.closest('.settings-section'))
      const headings = sections.flatMap((section) => within(section).queryAllByRole('heading', { level: 2, hidden: true }).map((heading) => heading.textContent?.trim() ?? ''))
      return [title, headings]
    })
}

// The panel reads DeviceClassContext, which defaults to mac. Headings follow that row, not the Node host.
const hostCapabilities = generatedPlatformCapabilities('mac')
const desktopOrder: [string, string[]][] = [
  ['Vault and backups', ['Vault', 'Backups']],
  ['AI and models', [
    'Model',
    'Model manager',
    ...(hostCapabilities.lanSync ? ['Share Ollama'] : []),
    'Semantic Search',
    'On-device models',
    ...(hostCapabilities.recognizeImageText ? ['Text recognition'] : []),
  ]],
  ['Integrations and agents', ['Browser history in chat', 'Browser Clipper']],
  ['Recovery and diagnostics', ['File errors', 'Actions']],
  ['Appearance and preferences', ['Appearance', 'Density', 'Text Size Offset %', 'Undo Notices', 'Dates and Learn', 'Notifications', 'Permissions', 'Learn sounds and haptics', 'View State']],
  ['Profile, assistant and dictation', ['Current User', 'System Prompt', 'Official Task Extractor', 'Speech to Text Backend']],
  ['Security and about', ['Acknowledgements']],
]

const mobileOrder: [string, string[]][] = [
  ['Vault and backups', ['Vault', 'Backups']],
  ['AI and models', []],
  ['Integrations and agents', ['Paired Mac Ollama', 'Components']],
  ['Recovery and diagnostics', ['File errors', 'Actions']],
  ['Appearance and preferences', ['Appearance', 'Density', 'Text Size Offset %', 'Undo Notices', 'Dates and Learn', 'Notifications', 'Permissions', 'Learn sounds and haptics', 'View State']],
  ['Profile, assistant and dictation', ['Current User', 'System Prompt', 'Official Task Extractor', 'Speech to Text Backend']],
  ['Security and about', ['Acknowledgements']],
]

describe('Settings section order', () => {
  it('records the desktop heading order', () => {
    render(<SettingsPanel {...baseProps()} />)
    expect(collectedOrder()).toEqual(desktopOrder)
  })

  it('records the mobile heading order', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    render(<SettingsPanel {...baseProps()} />)
    expect(collectedOrder()).toEqual(mobileOrder)
  })

  // API keys render nothing in this test, so a registration-order change is not visible in the headings above.
  it('places API keys at their order among the integration sections', () => {
    const components = Object.fromEntries(componentSectionIds.map((id) => [id, () => null])) as SettingsSectionContext['components']
    const context: SettingsSectionContext = {
      mobileBuild: false,
      workspaceReady: true,
      hasMountedVaults: true,
      lanSync: false,
      recognizeImageText: true,
      securityShown: true,
      components,
      shellBindings: {},
    }
    expect(sectionsOfGroup('integrations', context).map((section) => section.id)).toEqual([
      'browserHistoryTool', 'runMcpServers', 'browserClipperPairing', 'peopleDirectory', 'backgroundSync',
      'apiKeys', 'agentRuntime', 'components', 'agentRunLog', 'trackerMirror',
    ])
  })
})
