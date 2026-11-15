// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  lanSyncPanelMeta,
  browserExtensionMeta,
  browserExtensionNoticeAriaLabel,
  calendarDayContextMenu,
  macTextBehaviorPolicy,
  settingsPanelMeta,
  sidebarFooterMeta,
} from './panelMeta'
import { indexedStatusLabel, reindexButtonTooltip } from './uiText'

describe('panel metadata', () => {
  it('keeps field-specific Mac text behavior explicit', () => {
    expect(macTextBehaviorPolicy.objectId.autoCorrect).toBe('off')
    expect(macTextBehaviorPolicy.objectId.smartPunctuation).toBe(false)
    expect(macTextBehaviorPolicy.objectName.spellcheck).toBe(true)
    expect(macTextBehaviorPolicy.promptTemplate.preserveWhitespace).toBe(true)
  })

  it('defines LAN sync panel metadata in the domain layer', () => {
    expect(lanSyncPanelMeta.title).toBe('Sync')
    expect(lanSyncPanelMeta.sections.identity.label).toBe('Device name')
    expect(lanSyncPanelMeta.sections.identity.idLabel).toBe('Device ID')
    expect(lanSyncPanelMeta.sections.pairDevice.submitLabel).toBe('Pair')
    expect(lanSyncPanelMeta.sections.pairedDevices.syncLabel).toBe('Sync')
    expect(lanSyncPanelMeta.sections.pairedDevices.revokeLabel).toBe('Unpair')
    expect(lanSyncPanelMeta.sections.pairedDevices.rotateKeyLabel).toBe('Rotate Key')
    expect(lanSyncPanelMeta.sections.typeCode.label).toBe('Type Code')
    expect(lanSyncPanelMeta.sections.advertise.label).toBe('Create Pairing Code')
    expect(lanSyncPanelMeta.sections.status.emptyLabel).toBe('No sync events yet.')
  })

  it('defines calendar day context menu actions in the domain layer', () => {
    const actions = calendarDayContextMenu.map((item) => item.action)
    expect(actions).toContain('openDay')
    expect(actions).toContain('newTask')
    expect(calendarDayContextMenu.find((item) => item.action === 'newTask')?.label).toBe('New Task for This Day')
  })

  it('defines settings panel section metadata in the domain layer', () => {
    expect(settingsPanelMeta.sections.vault.label).toBe('Vault')
    expect(settingsPanelMeta.sections.modelManager.cards.active.label).toBe('Active')
    expect(settingsPanelMeta.sections.recoveryCenter.emptyLabel).toBe('No errors')
    expect(settingsPanelMeta.sections.recoveryCenter.errorsLabel).toBe('File errors')
    expect(settingsPanelMeta.sections.recoveryCenter.actionsLabel).toBe('Actions')
    expect(settingsPanelMeta.sections.systemPrompt.label).toBe('System Prompt')
    expect(settingsPanelMeta.sections.transcript.label).toBe('Speech to Text Backend')
    expect(settingsPanelMeta.sections.transcript.description).toBe('')
    expect(settingsPanelMeta.sections.transcript.languageLabel).toBe('Speech to Text Language')
  })

  it('defines browser extension metadata for each supported browser', () => {
    expect(browserExtensionMeta.chrome.installButtonLabel).toBe('Install Chrome Extension')
    expect(browserExtensionMeta.safari.updateButtonLabel).toBe('Update Safari Extension')
    expect(browserExtensionMeta.chrome.label).toBe('Chrome')
    expect(browserExtensionNoticeAriaLabel('Install complete')).toBe('Dismiss Install complete')
  })

  it('defines sidebar footer control labels in the domain layer', () => {
    expect(sidebarFooterMeta.reindex.tooltip).toBe('Rebuild the search index from the vault files')
    expect(indexedStatusLabel('2026-10-26T23:41:07')).toMatch(/^Indexed 11:41\s?PM$|^Indexed 23:41$/)
    expect(reindexButtonTooltip('Rebuild', 1234)).toBe(`Rebuild. ${(1234).toLocaleString()} changes indexed`)
    expect(reindexButtonTooltip('Rebuild', 0)).toBe('Rebuild')
    expect(sidebarFooterMeta.windowPin.pinnedLabel).toBe('Pinned')
    expect(sidebarFooterMeta.windowPin.unpinnedAriaLabel).toBe('Pin window on top')
    expect(sidebarFooterMeta.appMode.advancedLabel).toBe('Advanced')
    expect(sidebarFooterMeta.appMode.basicAriaLabel).toBe('Switch to advanced mode')
    expect(sidebarFooterMeta.extensionNotice.copyPathLabel).toBe('Copy manifest folder path')
  })
})
