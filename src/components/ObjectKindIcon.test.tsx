import { render } from '@testing-library/react'
import { isValidElement } from 'react'
import { describe, expect, it } from 'vitest'
import { iconForSidebarName, type SidebarIconName } from '../app/sidebarRegistry'
import type { UtilityPanelType, WorkspacePanel, WorkspaceSection } from '../app/types'
import { computeWorkspacePanelNativeIcon, type WorkspacePanelIconDeps } from '../app/workspacePanelTitle'
import { objectKindNativeSymbol, objectKinds } from '../domain/objectKindConfig'
import { generatedSidebarItems } from '../domain/poutineRules'
import { utilityPanelIcon, utilityPanelTitles } from '../domain/workspacePanelChrome'
import { ObjectKindIcon, ObjectReferenceKindIcon } from './ObjectKindIcon'
import { objectReferenceKindNativeSymbol } from './objectReferenceKindNativeSymbol'

const glyphOf = (node: unknown) => (isValidElement(node) ? node.type : undefined)
const sidebarGlyph = (name: string) => glyphOf(iconForSidebarName(name as SidebarIconName))
const panelSymbol = (panel: Partial<WorkspacePanel>) => computeWorkspacePanelNativeIcon(panel as WorkspacePanel, {} as WorkspacePanelIconDeps)

describe('ObjectKindIcon', () => {
  it('renders decorative icons for every object kind', () => {
    const { container } = render(
      <>
        {objectKinds.map((kind) => <ObjectKindIcon key={kind} kind={kind} />)}
      </>,
    )

    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(objectKinds.length)
  })

  // #5: one icon per kind, so a list, a reference or a tab never shows two kinds alike.
  it('gives every object kind its own icon, native symbol and navigation icon', () => {
    const { container } = render(<>{objectKinds.map((kind) => <span key={kind} data-kind={kind}><ObjectKindIcon kind={kind} /></span>)}</>)
    const iconOf = (kind: string) => [...(container.querySelector(`[data-kind="${kind}"] svg`)?.classList ?? [])].find((name) => name.startsWith('lucide-') && name !== 'lucide-icon')
    const icons = objectKinds.filter((kind) => kind !== 'task').map(iconOf)
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(icons.length)
    const symbols = objectKinds.map(objectKindNativeSymbol)
    expect(new Set(symbols).size).toBe(symbols.length)
    const listIcons = generatedSidebarItems.filter((item) => item.kind === 'objectList').map((item) => item.iconName)
    expect(new Set(listIcons).size).toBe(listIcons.length)
    const iconFor = (label: string) => generatedSidebarItems.find((item) => item.label === label)?.iconName
    expect(new Set([iconFor('Sources'), iconFor('Guides'), iconFor('Papers')]).size).toBe(3)
  })

  // #5 and E5: one icon, one meaning across the sidebar (Learn is not Studies, Review is not
  // Cards), and a utility's tab shows the icon its sidebar entry shows.
  it('gives every sidebar entry its own icon and native symbol, and a utility tab its sidebar icon', () => {
    const items = generatedSidebarItems.filter((item) => item.iconName && item.iconName !== 'none')
    const glyphs = items.map((item) => sidebarGlyph(item.iconName))
    expect(glyphs.every(Boolean)).toBe(true)
    const shared = items.filter((item, index) => glyphs.indexOf(glyphs[index]) !== index).map((item) => item.label)
    expect(shared).toEqual([])
    const symbols = items.flatMap((item) => item.kind === 'objectList'
      ? [panelSymbol({ type: 'list', section: item.section as WorkspaceSection })]
      : item.kind === 'utility' && item.utility in utilityPanelTitles ? [panelSymbol({ type: 'utility', utility: item.utility as UtilityPanelType })] : [])
    expect(symbols.filter((symbol, index) => symbols.indexOf(symbol) !== index)).toEqual([])
    for (const item of items) {
      if (item.kind !== 'utility' || !(item.utility in utilityPanelTitles)) continue
      expect(glyphOf(utilityPanelIcon(item.utility as UtilityPanelType, 14)), item.label).toBe(sidebarGlyph(item.iconName))
    }
  })

  // #5: the one chat/day branch: a chat and a day draw and name their own icon, never a kind's.
  it('draws a chat and a day apart from every kind, on screen and natively', () => {
    const kinds = ['chat', 'day', ...objectKinds.filter((kind) => kind !== 'task')] as const
    const { container } = render(<>{kinds.map((kind) => <span key={kind} data-kind={kind}><ObjectReferenceKindIcon kind={kind} /></span>)}</>)
    const icons = kinds.map((kind) => [...(container.querySelector(`[data-kind="${kind}"] svg`)?.classList ?? [])].find((name) => name.startsWith('lucide-') && name !== 'lucide-icon'))
    expect(new Set(icons).size).toBe(kinds.length)
    const symbols = ['chat', 'day', ...objectKinds].map((kind) => objectReferenceKindNativeSymbol(kind as 'chat'))
    expect(new Set(symbols).size).toBe(symbols.length)
  })
})
