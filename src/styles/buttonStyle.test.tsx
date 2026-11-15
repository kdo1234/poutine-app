import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Plus } from 'lucide-react'
import { ActionIconButton } from '../components/ActionIconButton'
import { TextButton } from '../components/TextButton'
import { MenuItem } from '../components/FormAtoms'
import { ListCreateButton } from '../components/ListCreateButton'
import { DockListSelectionToggle, DockLoadMoreButton } from '../components/DockListControls'
import { ObjectFilterButton } from '../components/ObjectList'
import { NoticeCard } from '../components/NoticeCard'
import { ObjectTabs } from '../components/ObjectPanelShared'
import { PhoneOverflowItem } from '../components/ObjectDetailPanel'
import { at } from '../test/at';

const root = resolve(__dirname, '../..')
const buttonsCss = readFileSync(resolve(__dirname, 'buttons.css'), 'utf8')
const themeCss = readFileSync(resolve(__dirname, 'theme.css'), 'utf8')
const markdownCss = readFileSync(resolve(__dirname, 'markdown.css'), 'utf8')
const uiStrategyDoc = readFileSync(resolve(root, 'docs/ui-component-strategy.md'), 'utf8')
const sidebarCss = readFileSync(resolve(__dirname, 'sidebar.css'), 'utf8')
const phoneNavigationCss = readFileSync(resolve(__dirname, 'phone-navigation.css'), 'utf8')
const chatCss = readFileSync(resolve(__dirname, 'chat.css'), 'utf8')
const composerCss = readFileSync(resolve(__dirname, 'composer.css'), 'utf8')
const hoverActionsCss = readFileSync(resolve(__dirname, 'hover-actions.css'), 'utf8')

function productionTsxFiles(dir: string): string[] {
  const entries = readdirSync(dir)
  return entries.flatMap((entry) => {
    const fullPath = join(dir, entry)
    const stats = statSync(fullPath)
    if (stats.isDirectory()) return productionTsxFiles(fullPath)
    if (!entry.endsWith('.tsx')) return []
    if (entry.includes('.test.') || entry.includes('.stories.')) return []
    return [fullPath]
  })
}

function cssFiles(dir: string): string[] {
  const entries = readdirSync(dir)
  return entries.flatMap((entry) => {
    const fullPath = join(dir, entry)
    const stats = statSync(fullPath)
    if (stats.isDirectory()) return cssFiles(fullPath)
    if (!entry.endsWith('.css')) return []
    return [fullPath]
  })
}

const sharedButtonRolePattern = /\b(button-base|button-icon-inline|button-icon-action|button-icon-toolbar|button-text|button-menu-row|button-option|button-build-status|text-button|icon-button|markdown-toolbar-button|phone-overflow-item|list-create-button|dock-list-select-toggle|dock-load-more|list-filter-button|textarea-expand-button|field-inline-icon-button|reference-open-button)\b/
const documentedButtonExceptionPattern = /\b(calendar-day|dock-row|dock-row-swipe-action|object-reference-display|person-pill-button|poutine-view-cell-link|source-chat-reference-control|vault-file-row)\b/
const allowedRawCssButtonSelectorPattern = /(\.markdown-body-mdxeditor .*button|\[class\*="_(?:dialogContent|largeDialogContent|linkDialogPopoverContent|tableColumnEditorPopoverContent|popoverContent)_"\](?::has\([^)]*\))?.*button|input\[type=file\]::file-selector-button)/

describe('button style contract', () => {
  it('sources the shared role classes and exceptions', () => {
    for (const role of [
      'button-base',
      'button-icon-inline',
      'button-icon-action',
      'button-icon-toolbar',
      'button-text',
      'button-menu-row',
      'button-danger',
      'button-selected',
      'button-subtle',
      'button-chip',
      'button-option',
      'button-recording',
      'button-error',
      'button-tab',
      'button-disabled-selected',
      'button-build-status',
      'button-no-sticky-focus',
      'button-borderless',
      'button-x',
    ]) {
      expect(uiStrategyDoc).toContain(role)
      expect(buttonsCss).toContain(`.${role}`)
    }
    expect(uiStrategyDoc).toContain('Legitimate Exceptions')
  })

  it('has primitives emit shared button role classes', () => {
    render(
      <>
        <ActionIconButton label="Inline"><Plus /></ActionIconButton>
        <ActionIconButton label="Panel" variant="panel"><Plus /></ActionIconButton>
        <ActionIconButton label="Toolbar" variant="toolbar"><Plus /></ActionIconButton>
        <TextButton icon={<Plus />}>Save</TextButton>
        <TextButton icon={<Plus />} variant="subtle">Subtle</TextButton>
        <MenuItem icon={<Plus />}>Open</MenuItem>
        <ListCreateButton label="New task" onClick={() => undefined} />
        <DockListSelectionToggle enabled selectedCount={2} onToggle={() => undefined} />
        <DockLoadMoreButton shown={10} total={20} onClick={() => undefined} />
        <ObjectFilterButton label="Tasks" active onClick={() => undefined} />
        <NoticeCard title="Error" message="Something failed" onCopy={() => undefined} onDismiss={() => undefined} />
        <ObjectTabs tabs={[{ id: 'details', label: 'Details' }]} activeTab="details" ariaLabel="Object tabs" onChange={() => undefined} />
        <PhoneOverflowItem icon={<Plus />} label="Delete" className="phone-overflow-item-danger" />
      </>,
    )

    expect(screen.getByRole('button', { name: 'Inline' })).toHaveClass('button-base', 'button-icon-inline')
    expect(screen.getByRole('button', { name: 'Panel' })).toHaveClass('button-base', 'button-icon-action')
    expect(screen.getByRole('button', { name: 'Toolbar' })).toHaveClass('button-base', 'button-icon-toolbar')
    expect(screen.getByRole('button', { name: 'Save' })).toHaveClass('button-base', 'button-text')
    expect(screen.getByRole('button', { name: 'Subtle' })).toHaveClass('button-base', 'button-text', 'button-subtle')
    expect(screen.getByRole('menuitem', { name: 'Open' })).toHaveClass('button-menu-row')
    expect(screen.getByRole('button', { name: 'New task' })).toHaveClass('button-base', 'button-icon-action')
    expect(screen.getByRole('button', { name: 'Select 2' })).toHaveClass('button-base', 'button-icon-action', 'button-selected')
    expect(screen.getByRole('button', { name: /load more/i })).toHaveClass('button-base', 'button-text')
    expect(screen.getByRole('button', { name: 'Tasks filter options' })).toHaveClass('button-base', 'button-icon-action', 'button-selected')
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveClass('button-base', 'button-icon-inline', 'button-error', 'button-x')
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveClass('button-base', 'button-text', 'button-tab', 'button-selected')
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveClass('button-menu-row', 'phone-overflow-item', 'phone-overflow-item-danger')
  })

  it('keeps selected and danger states centralized in buttons.css', () => {
    expect(buttonsCss).toMatch(/\.button-selected,[^{}]*\{[^{}]*border-color:\s*var\(--button-selected-border\);[^{}]*background:\s*var\(--button-selected-bg\);[^{}]*color:\s*var\(--button-selected-text\);/s)
    expect(buttonsCss).toMatch(/\.button-danger\s*\{[^{}]*border-color:\s*var\(--button-danger-border\);[^{}]*background:\s*var\(--button-danger-bg\);[^{}]*color:\s*var\(--button-danger-text\);/s)
  })

  it('composes pressed button motion with positional transforms', () => {
    expect(buttonsCss).toMatch(/\.button-base,[^{}]*\.sidebar nav a\s*\{[^{}]*--button-position-transform:\s*translate\(0,\s*0\);[^{}]*transform:\s*var\(--button-position-transform\);/s)
    expect(buttonsCss).toMatch(/\.button-base:active:not\(:disabled\),[^{}]*\.sidebar nav a:active\s*\{[^{}]*transform:\s*var\(--button-position-transform\) var\(--button-press-transform\);/s)
    expect(hoverActionsCss).toMatch(/\.hover-action-inline\s*\{[^{}]*--button-position-transform:\s*translate\(0,\s*0\);/s)
    expect(hoverActionsCss).toMatch(/\.hover-action-overlay-end\s*\{[^{}]*--button-position-transform:\s*translate\(0,\s*0\);/s)
  })

  it('draws hover actions inside their anchor instead of hanging them over the next field or row', () => {
    expect(hoverActionsCss).toMatch(/\.hover-action-inline\s*\{[^{}]*position:\s*relative;[^{}]*flex:\s*0 0 auto;/s)
    expect(hoverActionsCss).toMatch(/\.hover-action-overlay-end\s*\{[^{}]*position:\s*absolute;[^{}]*top:\s*0;[^{}]*inset-inline-end:\s*0;[^{}]*bottom:\s*0;/s)
    const hangingActions = ['reference-open-button', 'field-dictation-anchor', 'person-pill-open-button', 'chat-linked-object-edit-button', 'raw-text-path-copy-button']
    const styleFiles = readdirSync(__dirname).filter((name) => name.endsWith('.css'))
    for (const file of styleFiles) {
      const css = readFileSync(resolve(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '')
      for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
        const selector = rule[1] ?? ''
        if (!hangingActions.some((name) => selector.includes(`.${name}`))) continue
        expect(rule[2], `${file}: ${selector.trim()}`).not.toMatch(/top:\s*(calc\()?100%/u)
      }
    }
  })

  it('keeps button icon weight in the shared token contract', () => {
    for (const token of [
      '--button-icon-weight',
      '--button-icon-weight-hover',
      '--button-icon-weight-active',
      '--button-icon-weight-selected',
      '--button-icon-weight-danger',
      '--button-icon-weight-disabled',
      '--button-icon-weight-recording',
      '--button-icon-weight-toolbar',
      '--button-icon-weight-markdown-toolbar',
    ]) {
      expect(themeCss).toContain(token)
      expect(uiStrategyDoc).toContain(token)
    }
    expect(buttonsCss).toContain('--button-current-icon-weight')
    expect(buttonsCss).toMatch(/stroke-width:\s*var\(--button-current-icon-weight,\s*var\(--button-icon-weight\)\);/)
    expect(markdownCss).toContain('stroke-width: var(--button-icon-weight-markdown-toolbar, var(--button-icon-weight-toolbar));')
  })

  it('keeps markdown toolbar buttons separated and fully rounded at the scroll edge', () => {
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-toolbar\s*{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-toolbar \.markdown-toolbar-pinned\s*{[^}]*display:\s*flex;[^}]*flex:\s*0 0 auto;[^}]*min-width:\s*max-content;[^}]*margin-inline-start:\s*auto;/s)
    expect(markdownCss).not.toMatch(/\.markdown-body-mdxeditor \.mdxeditor-toolbar \.markdown-toolbar-pinned\s*{[^}]*width:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar\s*{[^}]*box-sizing:\s*border-box;[^}]*flex:\s*1 1 auto;[^}]*width:\s*100%;[^}]*padding-inline-end:\s*var\(--density-field-gap\);/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar-primary\s*{[^}]*box-sizing:\s*border-box;[^}]*flex:\s*1 1 auto;[^}]*max-width:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar-primary\s*{[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*0;[^}]*padding:\s*var\(--button-border-width\);[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*hidden;/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar-group\s*{[^}]*gap:\s*0;/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar-button\s*{[^}]*flex:\s*0 0 auto;[^}]*margin-inline:\s*0;[^}]*border-radius:\s*var\(--button-radius\);[^}]*border-start-start-radius:\s*var\(--button-radius\);[^}]*border-start-end-radius:\s*var\(--button-radius\);[^}]*border-end-start-radius:\s*var\(--button-radius\);[^}]*border-end-end-radius:\s*var\(--button-radius\);/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar-button \+ \.markdown-toolbar-button\s*{[^}]*margin-inline-start:\s*var\(--button-gap\);/s)
  })

  it('keeps markdown toolbar overlay menus on a defined visible z layer', () => {
    expect(markdownCss).not.toContain('--z-hover-actions')
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-toolbar\s*{[^}]*overflow:\s*visible;/s)
    expect(markdownCss).toMatch(/\.markdown-toolbar\s*{[^}]*z-index:\s*var\(--z-context-menu\);/s)
    expect(markdownCss).toMatch(/\.markdown-heading-menu\s*{[^}]*z-index:\s*var\(--z-context-menu\);/s)
    // The insert popover opens from the toolbar, which sits on the context-menu layer, so it must stack above it.
    const zToken = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+);`).exec(themeCss)?.[1])
    expect(zToken('--z-markdown-insert-popover')).toBeGreaterThan(zToken('--z-context-menu'))
    expect(markdownCss).toMatch(/\.markdown-insert-popover\s*{[^}]*z-index:\s*var\(--z-markdown-insert-popover,\s*var\(--z-context-menu\)\);/s)
  })

  it('hides markdown editor heading self-link markers', () => {
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor :is\(\.markdown-body-content, \.mdxeditor-root-contenteditable\) :is\(h1, h2, h3, h4, h5, h6\) > a\[href\^="#"\]:first-child\s*{[^}]*display:\s*none;/s)
  })

  it('styles MDX image dialog file controls with shared button tokens', () => {
    expect(markdownCss).toMatch(/\[class\*="_dialogContent_"\] input\[type=file\]::file-selector-button,\s*\n\[class\*="_largeDialogContent_"\] input\[type=file\]::file-selector-button\s*{[^}]*min-height:\s*var\(--button-text-min-height\);[^}]*border-radius:\s*var\(--button-radius\);/s)
    expect(markdownCss).toMatch(/\[class\*="_dialogContent_"\] form input:not\(\[type=file\]\),\s*\n\[class\*="_largeDialogContent_"\] form input:not\(\[type=file\]\),/s)
    expect(markdownCss).toMatch(/\[class\*="_dialogContent_"\] form input:not\(\[type=file\]\),[\s\S]*?border:\s*0;[\s\S]*?background:\s*transparent;[\s\S]*?color:\s*var\(--type-color-field,/)
    expect(markdownCss).toMatch(/\[class\*="_dialogContent_"\] button\[type="submit"\],\s*\n\[class\*="_largeDialogContent_"\] button\[type="submit"\]\s*{[^}]*background:\s*var\(--accent-bg,/s)
  })

  it('keeps MDX link preview actions compact', () => {
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]\s*{[^}]*display:\s*flex;[^}]*align-items:\s*center;/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]\s*{[^}]*padding-block:\s*var\(--density-field-gap\);[^}]*padding-inline:[^;]*var\(--panel-content-inset\b/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\] \[class\*="_actionButton_"\]\s*{[^}]*width:\s*var\(--button-inline-size\);[^}]*height:\s*var\(--button-inline-size\);/s)
    expect(markdownCss).not.toMatch(/\[class\*="_linkDialogPopoverContent_"\] button,\s*\n/)
  })

  it('styles the MDX edit-link form as a full-width stacked form', () => {
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]:has\(\[class\*="_linkDialogEditForm_"\]\)\s*{[^}]*display:\s*grid;[^}]*width:\s*min\(/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogEditForm_"\] \[class\*="_linkDialogInputWrapper_"\]\s*{[^}]*background:\s*var\(--field-bg,/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogEditForm_"\] input,[^{}]*\[class\*="_linkDialogEditForm_"\] \[class\*="_linkDialogInput_"\],[^{}]*\[class\*="_linkDialogEditForm_"\] \[class\*="_textInput_"\]\s*{[^}]*color:\s*var\(--type-color-field,[^}]*-webkit-text-fill-color:\s*var\(--type-color-field,/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]:has\(\[class\*="_linkDialogEditForm_"\]\) button,\s*\n\[class\*="_tableColumnEditorPopoverContent_"\] button,/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]:has\(\[class\*="_linkDialogEditForm_"\]\) \[class\*="_primaryButton_"\],/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogPopoverContent_"\]:has\(\[class\*="_linkDialogEditForm_"\]\) button\s*{[^}]*-webkit-text-fill-color:\s*var\(--button-text,/s)
    expect(markdownCss).toMatch(/\[class\*="_linkDialogEditForm_"\] button\s*{[^}]*border:[^;]*var\(--button-border\);[^}]*background:\s*var\(--button-bg\);[^}]*color:\s*var\(--button-text\);/s)
  })

  it('keeps migrated feature CSS from restating broad button state rules', () => {
    expect(sidebarCss).not.toMatch(/\.sidebar\s+nav\s+button\b/)
    expect(sidebarCss).not.toMatch(/\.sidebar\s+nav\s+button:(?:hover|active|focus|focus-visible)/)
    expect(phoneNavigationCss).not.toContain('.phone-slide-menu-item:active')
    expect(phoneNavigationCss).not.toContain('.phone-slide-menu-new-button:active')
    expect(phoneNavigationCss).not.toContain('.phone-slide-menu-icon-button:active')
    expect(chatCss).not.toMatch(/\.search-input-clear:(?:hover|focus-visible)/)
    expect(composerCss).not.toContain('.slash-command-menu button:hover')
  })

  it('does not use keyboard focus as sticky hover or pressed button fill', () => {
    for (const selector of [
      '.button-base:focus-visible:not(:disabled)',
      '.button-danger:focus-visible:not(:disabled)',
      '.button-error:focus-visible:not(:disabled)',
      '.button-subtle:focus-visible:not(:disabled)',
      '.text-button-subtle:focus-visible:not(:disabled)',
      '.button-chip:focus-visible:not(:disabled)',
      '.button-option:focus-visible:not(:disabled)',
      '.button-recording:focus-visible:not(:disabled)',
      '.button-tab:focus-visible:not(:disabled)',
      '.button-menu-row:focus-visible:not(:disabled)',
      '.phone-overflow-item:focus-visible:not(:disabled)',
    ]) {
      expect(buttonsCss).not.toContain(selector)
    }
  })

  it('keeps shared button CSS from depending on broad feature container selectors', () => {
    for (const selector of [
      'settings-action-list button',
      'eval-toolbar button',
      'eval-top-actions button',
      'topbar button',
      'dock-list-controls > button',
      'related-list-header-actions button',
      'object-suggestion-actions button',
      'transcript-status button',
      'job-actions button',
      'array-reference-entry > button',
      'calendar-toolbar button',
      'calendar-mode-toggle button',
      'composer button',
      'sidebar nav button',
      'chat-context-menu button',
      'workspace-tab-context-menu button',
      'open-panel-menu button',
      'eval-log-header button',
      'list-filter-popover-header button',
      'workspace-home-panel button',
    ]) {
      expect(buttonsCss).not.toContain(selector)
    }
  })

  it('keeps shared button visual rules keyed to semantic roles, not legacy component classes', () => {
    for (const legacySelector of [
      '.textarea-expand-button',
      '.field-inline-icon-button',
      '.reference-open-button',
      '.panel-raw-button',
      '.icon-button',
      '.list-create-button',
      '.dock-list-select-toggle',
      '.list-filter-button',
      '.git-repo-archive-row-button',
      '.dock-load-more',
      '.eval-result-toggle',
      '.eval-cell-action',
      '.eval-jump-button',
      '.list-filter-clear',
      '.object-history-restore',
      '.app-lock-button',
      '.sidebar-collapse-button',
      '.vault-button',
      '.model-refresh-button',
      '.settings-font-scale-reset',
      '.phone-slide-menu-build-button',
    ]) {
      expect(buttonsCss).not.toContain(legacySelector)
    }
  })

  it('requires production TSX buttons to use shared roles or documented exceptions', () => {
    const failures: string[] = []
    for (const filePath of [
      ...productionTsxFiles(resolve(root, 'src/app')),
      ...productionTsxFiles(resolve(root, 'src/components')),
      ...productionTsxFiles(resolve(root, 'src/eval')),
    ]) {
      // The primitives build their role classes in code (TextButton via textButtonDom.ts).
      if (filePath.endsWith('ActionIconButton.tsx') || filePath.endsWith('TextButton.tsx')) continue
      const source = readFileSync(filePath, 'utf8')
      for (const match of source.matchAll(/<button\b[\s\S]*?>/g)) {
        const tag = match[0].replace(/\s+/g, ' ')
        if (sharedButtonRolePattern.test(tag) || documentedButtonExceptionPattern.test(tag)) continue
        failures.push(`${filePath.replace(`${root}/`, '')}: ${tag}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps raw CSS button selector visual state limited to documented exception families', () => {
    const failures: string[] = []
    for (const filePath of cssFiles(resolve(root, 'src/styles'))) {
      const source = readFileSync(filePath, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = at(match, 1).trim().replace(/\s+/g, ' ')
        if (!/(^|[ .>#])button(?:[\s.#:[,]|\{)/.test(selector)) continue
        if (selector.includes('.button-base') || selector.includes('.button-text') || selector.includes('.button-menu-row')) continue
        if (allowedRawCssButtonSelectorPattern.test(selector)) continue
        if (!/(^|;)\s*(background(?:-color)?|color|border(?:-(?:color|top|right|bottom|left))?|box-shadow|opacity|transform|fill|stroke|outline(?:-color)?)\s*:/m.test(at(match, 2))) continue
        const line = source.slice(0, match.index).split('\n').length
        failures.push(`${filePath.replace(`${root}/`, '')}:${line}: ${selector}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps shared button visual state out of feature CSS except documented surface exceptions', () => {
    const sharedRolePattern = /\.(button-base|button-text|button-icon-inline|button-icon-action|button-icon-toolbar|button-menu-row|button-danger|button-selected|button-subtle|button-chip|button-option|button-recording|button-error|button-tab|button-disabled-selected|button-build-status|button-no-sticky-focus|button-borderless|button-x|phone-overflow-item|text-button)\b/
    const visualPropertyPattern = /(^|;)\s*(background(?:-color)?|color|border(?:-(?:color|top|right|bottom|left))?|box-shadow|opacity|transform|fill|stroke|outline(?:-color)?)\s*:/m
    const allowedFeatureVisualSelectorPattern = /(\.app-shell\[data-device-class="(?:ipad|iphone)"\] \.sidebar nav \.button-base:(?:hover|focus|focus-visible)|\.app-shell\[data-theme="dark"\] \.sidebar nav :is\(a, \.button-base\):not\(:disabled\)|\.workspace-tab \.button-tab)/
    const failures: string[] = []
    for (const filePath of cssFiles(resolve(root, 'src/styles'))) {
      if (filePath.endsWith('buttons.css')) continue
      const source = readFileSync(filePath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = at(match, 1).trim().replace(/\s+/g, ' ')
        const body = at(match, 2)
        if (!sharedRolePattern.test(selector)) continue
        if (!visualPropertyPattern.test(body)) continue
        if (allowedFeatureVisualSelectorPattern.test(selector)) continue
        const line = source.slice(0, match.index).split('\n').length
        failures.push(`${filePath.replace(`${root}/`, '')}:${line}: ${selector}`)
      }
    }
    expect(failures).toEqual([])
  })
})
