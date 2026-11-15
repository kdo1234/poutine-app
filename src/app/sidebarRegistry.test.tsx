import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { setDeviceClass } from './deviceClass'
import { buildCommandPaletteItems } from './commandPaletteModel'
import { mobileNavigationItems } from './mobileNavigationRegistry'
import { syncConflictBadgeAccessibleText } from './navRowModel'
import { generatedSidebarContextMenuRules, generatedSidebarItems } from '../domain/poutineRules'
import { kindFacts } from '../domain/kindData'
import { sidebarActionTarget, iconForSidebarName, objectKindForSidebarLabel, objectKindForSidebarSection, sidebarContextMenuRuleEnabledForTests, sidebarCreateActionForSection, sidebarFilterKindForSection, sidebarListMenuOptions, sidebarPlacementMenuOptions, sidebarPrimaryItems, sidebarSearchKindOptions, sidebarSearchLabel, sidebarSectionForNewAction, sidebarSectionForSearchKind, sidebarSingularLabelForSearchKind, sidebarUtilityRows, sidebarWorkspaceSectionMeta } from './sidebarRegistry'
import { platformUiPolicy } from './platformPolicy'
import type { WorkspacePanel } from './types'

describe('sidebar registry adapter', () => {
  it("the sidebar draws the object's icon", () => {
    const facts = kindFacts as Record<string, { objectIcon: string; pluralId: string }>
    const icons = Object.fromEntries(['person', 'project', 'note', 'transcript'].map((kind) => [kind, generatedSidebarItems.find((item) => item.id === facts[kind]?.pluralId)?.iconName]))
    expect(icons).toEqual(Object.fromEntries(['person', 'project', 'note', 'transcript'].map((kind) => [kind, facts[kind]?.objectIcon])))
  })

  it('derives primary left menu items in registry order', () => {
    const labels = sidebarPrimaryItems().map((item) => item.label)
    expect(labels).toEqual(expect.arrayContaining([
      'Chats',
      'People',
      'Projects',
      'Tasks',
      'Notes',
      'Transcripts',
      'Papers',
      'Sources',
      'Routines',
      'Teams',
      'Calendar',
      'Search',
    ]))
    expect(labels[0]).toBe('Chats')
    expect(labels.slice(-2)).toEqual(['Calendar', 'Search'])
  })

  it('hides the LAN sync entry when the host lacks the lanSync capability', () => {
    const withoutLanSync = { speechCapture: false, paperDrawing: false, lanSync: false, localInference: false, secureKeyStorage: false, quickCapture: false }
    const labels = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, capabilities: withoutLanSync }).flat().map((item) => item.label)
    expect(labels).toEqual(['Learn', 'Models', 'Guides', 'History', 'Jobs (0)', 'Integrity'])

    const withLanSync = { ...withoutLanSync, lanSync: true }
    const restored = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, capabilities: withLanSync }).flat().map((item) => item.label)
    expect(restored).toContain('Sync')
  })

  it('filters advanced utilities and keeps utility rows to two buttons', () => {
    expect(sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 3 }).flat().map((item) => item.label)).toEqual([
      'Learn',
      'Models',
      'Sync',
      'Guides',
      'History',
      'Jobs (3)',
      'Integrity',
    ])
    expect(sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0, dueFlashcardCount: 4 }).flat().map((item) => item.label)).toContain('Learn (4)')

    const advancedRows = sidebarUtilityRows({ advancedMode: true, activeBackgroundJobCount: 3 })
    expect(advancedRows.flat().map((item) => item.label)).toEqual([
      'Learn',
      'Models',
      'Sync',
      'Guides',
      'History',
      'Pairs',
      'Eval',
      'Compare',
      'Jobs (3)',
      'Files',
      'Integrity',
      'Schema',
      'SQL',
    ])
    expect(advancedRows.flat().find((item) => item.actionId === 'utility.modelInfo')?.iconName).toBe('brain')
    expect(advancedRows.flat().find((item) => item.actionId === 'utility.modelInfo')?.view).toBe('model-info')
    expect(advancedRows.flat().find((item) => item.actionId === 'eval.models')?.view).toBe('model-comparison')
    expect(advancedRows.flat().find((item) => item.actionId === 'eval.pairs')?.iconName).toBe('comparison-diamonds')
    expect(advancedRows.flat().find((item) => item.actionId === 'eval.extractor')?.iconName).toBe('eval-question')
    expect(advancedRows.flat().find((item) => item.actionId === 'eval.models')?.iconName).toBe('compare-vs')
    expect(advancedRows.flat().find((item) => item.actionId === 'utility.jobs')?.iconName).toBe('zap')
    expect(advancedRows.flat().find((item) => item.actionId === 'utility.files')?.iconName).toBe('folder-tree')
    expect(advancedRows.flat().find((item) => item.actionId === 'utility.integrity')?.iconName).toBe('shield-check')
    expect(advancedRows.every((row) => row.length <= 2)).toBe(true)
  })

  it('keeps developer panels advanced-only in the sidebar, phone nav and palette (D4b)', () => {
    const advancedViews = new Set(generatedSidebarItems.filter((item) => 'view' in item && item.advancedOnly).map((item) => ('view' in item ? item.view : undefined)))
    const basicLabels = sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 0 }).flat().map((item) => item.view)
    for (const view of advancedViews) expect(basicLabels).not.toContain(view)

    const phoneViews = mobileNavigationItems().map((item) => item.activeKey)
    for (const view of advancedViews) expect(phoneViews).not.toContain(view)
    expect(phoneViews).toContain('jobs')
    expect(phoneViews).toContain('integrity')

    const palette = buildCommandPaletteItems({
      query: '',
      commands: [],
      workspacePanels: [],
      utilityRows: sidebarUtilityRows({ advancedMode: false, activeBackgroundJobCount: 1 }),
      settingsItem: { label: 'Settings', view: 'settings' },
      workspacePanelTitle: () => undefined,
    }).map((item) => item.title)
    for (const title of ['Schema', 'SQL', 'Pairs', 'Eval', 'Compare']) expect(palette).not.toContain(title)
    expect(palette).toContain('Jobs (1)')
    expect(palette).toContain('Integrity')
    expect(syncConflictBadgeAccessibleText(1)).toBe('1 sync conflict needs attention')
    expect(syncConflictBadgeAccessibleText(2)).toBe('2 sync conflicts need attention')
  })

  it('resolves utility and eval action targets from generated view metadata', () => {
    expect(sidebarActionTarget('utility.modelInfo')).toEqual({ kind: 'utility', view: 'model-info' })
    expect(sidebarActionTarget('utility.files')).toEqual({ kind: 'utility', view: 'files' })
    expect(sidebarActionTarget('eval.models')).toEqual({ kind: 'eval', view: 'model-comparison' })
  })

  it('renders advanced workflow icons with shared geometry classes', () => {
    const { container, rerender } = render(<>{iconForSidebarName('comparison-diamonds')}</>)
    expect(container.querySelector('.sidebar-comparison-diamonds-icon')).toBeInTheDocument()
    expect(container.querySelectorAll('.sidebar-comparison-diamonds-icon path')).toHaveLength(2)
    expect(container.querySelector('.sidebar-comparison-diamonds-icon path')).toHaveAttribute('stroke-width', '1.5')

    rerender(<>{iconForSidebarName('eval-question')}</>)
    expect(container.querySelector('.sidebar-eval-question-icon')).toHaveAttribute('data-symbol', '?')
    expect(container.querySelector('.sidebar-symbol-mark')).toHaveAttribute('data-char', '?')

    rerender(<>{iconForSidebarName('compare-vs')}</>)
    expect(container.querySelector('.sidebar-compare-vs-icon')).toHaveAttribute('data-symbol', 'V')
    expect(container.querySelector('.sidebar-symbol-mark')).toHaveAttribute('data-char', 'V')
  })

  it('resolves list context menu variants from open list state', () => {
    expect(sidebarListMenuOptions('projects', []).options.map((item) => item.label)).toEqual([
      'Open',
      'Open in Same Group',
      'Replace Current Tab',
    ])

    const panels: WorkspacePanel[] = [{ id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' }]
    expect(sidebarListMenuOptions('projects', panels).options.map((item) => item.label)).toEqual([
      'Focus open tab',
      'Open new instance in new group',
      'Open new instance in same group',
    ])
  })

  it('applies the registry platforms to sidebar context menus: the iPhone shows Open and Replace only (P2)', () => {
    expect(sidebarListMenuOptions('projects', [], 'iphone').options.map((item) => [item.label, item.mode])).toEqual([
      ['Open', 'new-group'],
      ['Replace Current Tab', 'replace-current'],
    ])
    // An open list's new instance in the same group needs a second group.
    const panels: WorkspacePanel[] = [{ id: 'list:projects', vaultId: 'vault_test', type: 'list', section: 'projects' }]
    expect(sidebarListMenuOptions('projects', panels, 'iphone').options.map((item) => [item.label, item.disabled])).toEqual([
      ['Focus open tab', false],
      ['Open new instance in new group', false],
      ['Open new instance in same group', true],
    ])
  })

  it('every enableWhen in the navigation registry is understood', () => {
    const rows = [
      ...generatedSidebarContextMenuRules.objectList.opened,
      ...generatedSidebarContextMenuRules.objectList.unopened,
      ...generatedSidebarContextMenuRules.placement,
    ]
    const conditions = rows.flatMap((row) => (row.enableWhen ? [row.enableWhen] : []))
    expect(conditions.length).toBeGreaterThan(0)
    const policy = platformUiPolicy('mac')
    for (const enableWhen of conditions) {
      expect(enableWhen === 'true' || enableWhen === 'platform.supportsMultiplePanelGroups', enableWhen).toBe(true)
      expect(typeof sidebarContextMenuRuleEnabledForTests(enableWhen, policy)).toBe('boolean')
    }
  })

  it('an unknown condition throws', () => {
    expect(() => sidebarContextMenuRuleEnabledForTests('not.a.real.condition', platformUiPolicy('mac'))).toThrow(
      'The sidebar menu condition "not.a.real.condition" is not one this build understands (src/app/sidebarRegistry.tsx).',
    )
  })

  it('uses the real device class when no platform is passed, so iPhone is not offered the same group', () => {
    setDeviceClass('iphone')
    try {
      const rows = [['Open', 'new-group'], ['Replace Current Tab', 'replace-current']]
      expect(sidebarListMenuOptions('projects', []).options.map((item) => [item.label, item.mode])).toEqual(rows)
      expect(sidebarPlacementMenuOptions().map((item) => [item.label, item.mode])).toEqual(rows)
    } finally {
      setDeviceClass('mac')
    }
  })

  it('resolves object kinds from generated sidebar registry sections and labels', () => {
    expect(objectKindForSidebarSection('people')).toBe('person')
    expect(objectKindForSidebarSection('tasks')).toBe('task')
    expect(objectKindForSidebarSection('sources')).toBe('source')
    expect(objectKindForSidebarSection('calendar')).toBeNull()
    expect(objectKindForSidebarLabel('People')).toBe('person')
    expect(objectKindForSidebarLabel('Notes')).toBe('note')
    expect(objectKindForSidebarLabel('Sources')).toBe('source')
  })

  it('resolves list create actions from generated sidebar registry metadata', () => {
    expect(sidebarCreateActionForSection('tasks')).toEqual({ actionId: 'new.task', ariaLabel: 'New task' })
    expect(sidebarCreateActionForSection('people')).toEqual({ actionId: 'new.person', ariaLabel: 'New person' })
    expect(sidebarCreateActionForSection('sources')).toEqual({ actionId: 'new.source', ariaLabel: 'New source' })
    expect(sidebarCreateActionForSection('calendar')).toBeNull()
    expect(sidebarSectionForNewAction('new.task')).toBe('tasks')
    expect(sidebarSectionForNewAction('new.chat')).toBe('chats')
    expect(sidebarSectionForNewAction('new.source')).toBe('sources')
  })

  it('resolves filter kinds from generated sidebar registry metadata', () => {
    expect(sidebarFilterKindForSection('tasks')).toBe('task')
    expect(sidebarFilterKindForSection('people')).toBe('person')
    expect(sidebarFilterKindForSection('papers')).toBe('paper')
    expect(sidebarFilterKindForSection('sources')).toBe('source')
    expect(sidebarFilterKindForSection('search')).toBe('search')
    expect(sidebarFilterKindForSection('calendar')).toBeNull()
    expect(sidebarFilterKindForSection('chats')).toBeNull()
  })

  it('resolves search labels and result labels from generated sidebar registry metadata', () => {
    expect(sidebarSearchLabel('tasks')).toBe('Search tasks')
    expect(sidebarSearchLabel('calendar')).toBe('Filter calendar items')
    expect(sidebarSearchLabel('search')).toBe('Search vault')
    expect(sidebarWorkspaceSectionMeta().tasks).toMatchObject({ title: 'Tasks', searchLabel: 'Search tasks', searchPlaceholder: 'Search' })
    expect(sidebarSectionForSearchKind('person')).toBe('people')
    expect(sidebarSectionForSearchKind('chat')).toBe('chats')
    expect(sidebarSingularLabelForSearchKind('person')).toBe('Person')
    expect(sidebarSingularLabelForSearchKind('transcript')).toBe('Transcript')
    expect(sidebarSearchKindOptions().map((option) => option.kind)).toEqual(expect.arrayContaining(['chat', 'person', 'project', 'task', 'note', 'transcript', 'paper', 'source', 'routine', 'report', 'card']))
    expect(sidebarSearchKindOptions().find((option) => option.kind === 'project')?.label).toBe('Projects')
  })
})
