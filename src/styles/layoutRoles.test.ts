// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports, readNumericDeclaration } from './testCssImports'
import { at } from '../test/at';

const stylesDir = resolve(__dirname)
const cssByFile = Object.fromEntries(
  readdirSync(stylesDir)
    .filter((file) => file.endsWith('.css'))
    .map((file) => [file, readCssWithImports(resolve(stylesDir, file))]),
)
const allCss = Object.values(cssByFile).join('\n')
const formsFieldsCss = at(cssByFile, 'forms-fields.css')
const fieldControlsCss = at(cssByFile, 'field-controls.css')
const referenceArrayCss = at(cssByFile, 'reference-array.css')
const referencePickerCss = at(cssByFile, 'reference-picker.css')
const fieldChromeCss = at(cssByFile, 'field-chrome.css')
const fieldDictationCss = at(cssByFile, 'field-dictation.css')
const hoverActionsCss = at(cssByFile, 'hover-actions.css')
const workspaceTabsCss = at(cssByFile, 'workspace-tabs.css')
const panelsCss = at(cssByFile, 'panels.css')
const chatCss = at(cssByFile, 'chat.css')
const dockListCss = at(cssByFile, 'dock-list.css')
const themeCss = at(cssByFile, 'theme.css')
const sidebarCss = at(cssByFile, 'sidebar.css')
const editorsDocsCss = at(cssByFile, 'editors-docs.css')
const jobsPanelCss = at(cssByFile, 'jobs-panel.css')
const utilityPanelShellCss = at(cssByFile, 'utility-panel-shell.css')
const markdownCss = at(cssByFile, 'markdown.css')

function rulesForSelector(selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- selector is controlled test fixture text and escaped before interpolation.
  const matcher = new RegExp(`[^{}]*${escaped}[^{}]*\\{[^{}]*\\}`, 'g')
  return allCss.match(matcher) ?? []
}

describe('spacing tokens (UI-1)', () => {
  it('writes a negative margin as a --space-neg-* token, not a raw length', () => {
    const raw: string[] = []
    for (const [file, css] of Object.entries(cssByFile)) {
      if (file === 'app-lock.css') continue // outside .app-shell: the scale does not resolve there
      for (const match of css.matchAll(/(?<![\w-])margin[a-z-]*\s*:[^;{}]*/gu)) {
        if (/(?<![\w.])-(?!1px\b)\d*\.?\d+(?:px|rem|em)\b/u.test(match[0])) raw.push(`${file}: ${match[0].trim()}`)
      }
    }
    expect(raw).toEqual([])
  })

  it('reads the shell tokens that are always defined without a px fallback', () => {
    const fallbacks = [...allCss.matchAll(/var\(--(?:space-[\w-]+|density-field-gap|density-touch-target|panel-content-inset|field-radius),\s*[^)]*\)/gu)].map((match) => match[0])
    expect(fallbacks).toEqual([])
  })
})

describe('layout role CSS boundaries', () => {
  it('lets a one-line field\'s input shrink to its row, so a large text size never pushes the field off screen', () => {
    expect(fieldChromeCss).toMatch(/\.text-input-control > input\s*{[^}]*min-width:\s*0;/s)
  })

  it('keeps a repeat picker day\'s name right under its box: the box takes no text-input minimum height', () => {
    expect(fieldChromeCss).toMatch(/\.recurrence-picker \.icon-checkbox-control \.box-input\s*{[^}]*min-height:\s*0;[^}]*margin-block:\s*0;/s)
    expect(fieldChromeCss).toMatch(/\.recurrence-picker \.icon-checkbox-control\s*{[^}]*row-gap:\s*var\(--space-0-5\);/s)
  })

  it('keeps a chooser popover\'s search field inside it with even margins, and out of its width', () => {
    const rule = referencePickerCss.match(/\.reference-picker-popover \.reference-picker-search\s*{([^}]*)}/s)?.[1] ?? ''
    expect(rule).toMatch(/box-sizing:\s*border-box;/)
    expect(rule).toMatch(/width:\s*calc\(100% - 8px\);/)
    expect(rule).toMatch(/margin:\s*var\(--space-1\) var\(--space-1\) var\(--space-1-5\);/)
    // The rows set the popover's width, not the search input's default size.
    expect(rule).toMatch(/contain:\s*inline-size;/)
  })

  it('does not infer list panel scroll behavior from child-specific selectors', () => {
    expect(allCss).not.toContain('.panel-body:has(')
    expect(allCss).not.toContain('panel-list-content-own-scroll')
    expect(allCss).toContain('.panel-body-list')
  })

  it('keeps shared panel scroll containers from clipping bottom content', () => {
    expect(panelsCss).toMatch(/\.panel-body\s*{[^}]*--panel-scroll-end-padding:\s*[1-9][0-9.]*px;[^}]*box-sizing:\s*border-box;/s)
    expect(panelsCss).toContain('--screen-scroll-inset-inline: var(--panel-content-inset)')
    expect(panelsCss).toContain('--screen-scroll-inset-top: var(--panel-content-top)')
    expect(panelsCss).toContain('--screen-scroll-inset-bottom: var(--panel-scroll-end-padding)')
    // Mobile: at least the home-indicator/keyboard end padding the app shell defines (U5).
    expect(panelsCss).toContain('--screen-scroll-end-padding: max(var(--screen-scroll-inset-bottom), var(--mobile-scroll-end-padding, 0px))')
    expect(panelsCss).toContain('--screen-scroll-safe-bottom: var(--mobile-safe-area-bottom, 0px)')
    expect(panelsCss).toContain('--screen-scroll-keyboard-bottom: var(--mobile-visible-bottom-inset, 0px)')
    expect(panelsCss).toMatch(/\.app-shell\[data-device-class="mac"\] \.panel-body\s*{[^}]*--panel-scroll-end-padding:\s*0px;[^}]*}/s)
    expect(panelsCss).toMatch(/\.screen-scroll\s*{[^}]*padding-top:\s*var\(--screen-scroll-inset-top\);[^}]*padding-inline-start:\s*var\(--screen-scroll-inset-inline\);[^}]*padding-inline-end:\s*var\(--screen-scroll-inset-inline\);/s)
    expect(panelsCss).toMatch(/\.screen-scroll-tool,\s*\.screen-scroll-scroll,\s*\.screen-scroll-form\s*{[^}]*padding-bottom:\s*var\(--screen-scroll-end-padding\);[^}]*scroll-padding-bottom:\s*var\(--screen-scroll-end-padding\);/s)
    expect(panelsCss).toMatch(/\.screen-scroll-list\s*{[^}]*padding-bottom:\s*var\(--screen-scroll-end-padding\);[^}]*scroll-padding-bottom:\s*var\(--screen-scroll-end-padding\);/s)
    expect(panelsCss).toMatch(/\.screen-scroll-chat\s*{[^}]*padding-top:\s*var\(--screen-scroll-inset-top\);[^}]*padding-inline-start:\s*var\(--screen-scroll-inset-inline\);[^}]*scroll-padding-bottom:\s*var\(--screen-scroll-end-padding\);/s)
    expect(panelsCss).not.toMatch(/\.screen-scroll-chat\s*{[^}]*padding-inline-end:\s*var\(--screen-scroll-inset-inline\);/s)
    expect(chatCss).toMatch(/\.chat-panel-metadata-row\s*{[^}]*padding:\s*0;/s)
    expect(chatCss).not.toMatch(/\.chat-panel-metadata-row\s*{[^}]*padding:\s*0 var\(--screen-scroll-inset-inline\);/s)
  })

  it('defines generic screen content and nested subscroll roles', () => {
    expect(panelsCss).toMatch(/\.screen-content\s*{[^}]*box-sizing:\s*border-box;[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*overflow:\s*visible;[^}]*padding:\s*0;/s)
    expect(panelsCss).toMatch(/\.screen-subscroll\s*{[^}]*box-sizing:\s*border-box;[^}]*min-width:\s*0;[^}]*min-height:\s*0;[^}]*overflow:\s*auto;[^}]*scrollbar-gutter:\s*stable;/s)
  })

  it('keeps utility content wrappers from reclaiming full-page scrolling or padding', () => {
    for (const [css, selector] of [
      [editorsDocsCss, '.docs-content'],
      [editorsDocsCss, '.schema-content'],
      [editorsDocsCss, '.sql-content'],
      [jobsPanelCss, '.jobs-panel'],
      [utilityPanelShellCss, '.eval-panel'],
    ] as const) {
      const rules = Array.from(css.matchAll(new RegExp(`[^{}]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{}]*\\{[^{}]*\\}`, 'g')), (match) => match[0])
      expect(rules.length, selector).toBeGreaterThan(0)
      for (const rule of rules) {
        expect(rule, selector).not.toMatch(/overflow(?:-[xy])?:\s*(?:auto|scroll)/)
        expect(rule, selector).not.toMatch(/padding(?:-[\w-]+)?:\s*(?!0\b)/)
      }
    }
  })

  it('keeps shell-rendered panel bodies on the shared screen-scroll role path', () => {
    const objectDetailPanel = readFileSync(resolve(__dirname, '../components/ObjectDetailPanel.tsx'), 'utf8')
    const renderPanelShell = readFileSync(resolve(__dirname, '../app/renderPanelShell.tsx'), 'utf8')
    expect(objectDetailPanel).toContain("'screen-scroll'")
    expect(objectDetailPanel).toContain('`screen-scroll-${bodyRole}`')
    expect(renderPanelShell).toContain('bodyRole={options.bodyRole}')
  })

  it('lets headerless panel body scrollviews fill the panel even with overlay action anchors', () => {
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-panel > \.workspace-panel-card-no-header > \.panel-body\s*{[^}]*grid-row:\s*1 \/ -1;[^}]*}/s)
  })

  it('keeps calendar end spacing inside the calendar scroll container on Mac', () => {
    expect(dockListCss).not.toContain('.app-shell[data-device-class="mac"] .calendar-scroll-end-spacer')
    expect(at(cssByFile, 'calendar.css')).not.toContain('.calendar-scroll-end-spacer')
    expect(dockListCss).not.toContain('.panel-body-list:has(.panel-list-content-calendar)')
    expect(dockListCss).not.toMatch(/\.app-shell\[data-device-class="mac"\] \.panel-list-content-calendar\s*{[^}]*padding-bottom:/s)
    expect(dockListCss).toMatch(/\.panel-list-content-calendar\s*{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*min-height:\s*100%;[^}]*height:\s*auto;[^}]*overflow:\s*visible;/s)
    expect(dockListCss).not.toMatch(/\.panel-list-content-calendar\s*{[^}]*grid-template-rows:/s)
    expect(at(cssByFile, 'calendar.css')).toMatch(/\.calendar-grid\s*{[^}]*flex:\s*1 0 auto;[^}]*grid-template-rows:\s*auto repeat\(6,\s*minmax\(72px,\s*1fr\)\);/s)
    expect(at(cssByFile, 'calendar.css')).not.toMatch(/\.calendar-grid\s*{[^}]*height:\s*100%;/s)
  })

  it('keeps the calendar flex rule specificity-boosted so it wins over the base .panel-list-content grid', () => {
    // calendar.css (.panel-list-content { display:grid; align-content:stretch }) @imports AFTER
    // dock-list.css. At equal (0,1,0) specificity it would win, turning the calendar into a stretch
    // grid that spreads extra height as gaps between rows and never extends the day cells. The
    // doubled .panel-list-content qualifier (0,2,0) is required so display:flex + min-height:100%
    // win (the latter also beating .panel-body > :only-child { min-height: 0 }).
    expect(dockListCss).toMatch(/\.panel-list-content\.panel-list-content-calendar\s*{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*min-height:\s*100%;/s)
  })

  it('gives Mac/iPad a calendar bottom inset equal to the inline inset, while iPhone keeps grid-to-bottom', () => {
    // Mac/iPad: the space under the last week row should equal the panel-edge-to-first-day-box gap.
    // The scroll container's default end inset is 0 on Mac and ~20px on iPad; pin padding-bottom to the
    // inline inset so bottom == left. :has() gives (0,2,0) to beat the base .screen-scroll-list.
    expect(dockListCss).toMatch(/\.screen-scroll-list:has\(> \.panel-list-content-calendar\)\s*{[^}]*padding-bottom:\s*var\(--screen-scroll-inset-inline\);/s)
    // iPhone: no pinned bottom strip — the grid extends to the screen bottom. Override the uniform rule
    // back to 0 on the scroller (0,4,0 beats it) and carry the inset as scrollable spacing in the content.
    expect(at(cssByFile, 'mobile-layout.css')).toMatch(/\.app-shell\[data-device-class="iphone"\] \.screen-scroll-list:has\(> \.panel-list-content-calendar\)\s*{[^}]*padding-bottom:\s*0;/s)
    expect(at(cssByFile, 'mobile-layout.css')).toMatch(/\.app-shell\[data-device-class="iphone"\] \.panel-list-content\.panel-list-content-calendar\s*{[^}]*min-height:\s*calc\(100% \+ var\(--screen-scroll-end-padding\)\);[^}]*padding-bottom:\s*var\(--screen-scroll-end-padding\);/s)
  })

  it('keeps list views scrollable even when rows do not fill the panel', () => {
    const listPanelBodies = readFileSync(resolve(__dirname, '../app/listPanelBodies.tsx'), 'utf8')
    const datePanel = readFileSync(resolve(__dirname, '../components/panels/DatePanel.tsx'), 'utf8')
    expect(panelsCss).toMatch(/\.screen-scroll-list\s*{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow-y:\s*scroll;/s)
    expect(panelsCss).toMatch(/\.object-list-panel\s*{[^}]*display:\s*flex;[^}]*flex:\s*1 1 auto;[^}]*flex-direction:\s*column;[^}]*min-height:\s*0;/s)
    expect(panelsCss).toMatch(/\.panel-body-list > \.main-dock-list,\s*\.panel-body-list > \.object-list-panel > \.main-dock-list\s*{[^}]*flex:\s*0 0 auto;[^}]*height:\s*auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*visible;/s)
    expect(panelsCss).toMatch(/\.main-dock-list\s*{[^}]*height:\s*auto;[^}]*overflow-y:\s*visible;/s)
    expect(panelsCss).not.toMatch(/\.panel-body-list > \.main-dock-list[^{}]*\{[^{}]*overflow-y:\s*(?:auto|scroll)/s)
    expect(listPanelBodies).toContain("function renderMainDockList(items: DockListItem[], paginationKey: string, emptyLabel: string | undefined, more?: DockListMore, onSelectTag?: (tag: string) => void, addNote?: InlineNoteScope): ReactNode")
    expect(listPanelBodies).toContain("return deps.dock.renderDockList(items, { className: 'main-dock-list', paginationKey, emptyLabel, ...(more ? { more } : {}), ...(onSelectTag ? { onSelectTag } : {}), ...(addNote ? { addNote } : {}) })")
    expect(listPanelBodies).toContain('listView={renderMainDockList(calendarItems, calendarListKey,')
    expect(datePanel).toContain("{ className: 'main-dock-list', emptyLabel, paginationKey: dayListKey }")
  })

  it('keeps chat panels full-height while preserving the shared screen-scroll role', () => {
    expect(panelsCss).toMatch(/\.screen-scroll-chat\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);[^}]*height:\s*100%;[^}]*overflow:\s*hidden;[^}]*padding-top:\s*var\(--screen-scroll-inset-top\);[^}]*padding-inline-start:\s*var\(--screen-scroll-inset-inline\);/s)
    expect(panelsCss).not.toMatch(/\.screen-scroll-chat\s*{[^}]*padding-inline-end:\s*var\(--screen-scroll-inset-inline\);/s)
    expect(panelsCss).toMatch(/\.screen-scroll-chat > :only-child\s*{[^}]*height:\s*100%;[^}]*min-height:\s*0;/s)
  })

  it('keeps full-height text panels on shared panel spacing while preserving full-height content', () => {
    expect(panelsCss).not.toContain('.panel-body-edge-to-edge')
    expect(panelsCss).not.toContain('.screen-scroll-edge')
    expect(panelsCss).toMatch(/\.panel-body-raw > :only-child,\s*\.panel-body-full-height-editor > :only-child\s*{[^}]*height:\s*100%;/s)
    expect(panelsCss).toMatch(/\.raw-text-viewer\s*{[^}]*height:\s*100%;[^}]*box-sizing:\s*border-box;[^}]*margin:\s*0;/s)
    expect(formsFieldsCss).toMatch(/\.object-full-height-editor > \.schema-field\.schema-field-full,[^{}]*\.object-full-height-editor > \.schema-field\.schema-field-full > \.markdown-body-editor[^{}]*\{[^}]*height:\s*100%;/s)
  })

  it('keeps the markdown body Pencil hit area on the editable surface', () => {
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-root-contenteditable,[^{}]*\.markdown-body-mdxeditor \.mdxeditor-source-editor,[^{}]*\.markdown-body-mdxeditor \.cm-editor\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);[^}]*height:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-diff-source-wrapper\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);[^}]*height:\s*100%;[^}]*pointer-events:\s*none;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-rich-text-editor,[^{}]*\.markdown-body-mdxeditor \.mdxeditor-root-contenteditable > div\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);[^}]*height:\s*100%;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-rich-text-editor,[^{}]*\.markdown-body-mdxeditor \.mdxeditor-root-contenteditable > div\s*{[^}]*pointer-events:\s*none;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.mdxeditor-root-contenteditable,[^{}]*\.markdown-body-mdxeditor \.mdxeditor-source-editor,[^{}]*\.markdown-body-mdxeditor \.cm-editor,[^{}]*\.markdown-body-mdxeditor \.markdown-body-content\s*{[^}]*pointer-events:\s*auto;/s)
  })

  it('keeps markdown source line numbers aligned before CodeMirror remeasures', () => {
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.cm-editor,[^{}]*\.markdown-body-mdxeditor \.cm-scroller,[^{}]*\.markdown-body-mdxeditor \.cm-content,[^{}]*\.markdown-body-mdxeditor \.cm-line,[^{}]*\.markdown-body-mdxeditor \.cm-gutterElement\s*{[^}]*line-height:\s*var\(--type-code-line-height\);/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.cm-gutters\s*{[^}]*flex-shrink:\s*0;/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.cm-lineNumbers\s*{[^}]*flex:\s*0 0 calc\(3ch \+ 10px\);[^}]*width:\s*calc\(3ch \+ 10px\);[^}]*min-width:\s*calc\(3ch \+ 10px\);/s)
    expect(markdownCss).toMatch(/\.markdown-body-mdxeditor \.cm-lineNumbers \.cm-gutterElement\s*{[^}]*box-sizing:\s*border-box;[^}]*display:\s*flex;[^}]*align-items:\s*flex-start;[^}]*justify-content:\s*flex-end;[^}]*width:\s*calc\(3ch \+ 10px\);[^}]*min-width:\s*calc\(3ch \+ 10px\);[^}]*max-width:\s*calc\(3ch \+ 10px\);[^}]*padding-inline:\s*0 var\(--space-2-5\);[^}]*text-align:\s*end;/s)
  })

  it('keeps field hover action layers above field controls and below menus', () => {
    const hoverLayerZ = readNumericDeclaration(themeCss, '.app-shell', '--z-hover-action-layer')
    const panelActionMenuZ = readNumericDeclaration(themeCss, '.app-shell', '--z-panel-action-menu')
    const contextMenuZ = readNumericDeclaration(themeCss, '.app-shell', '--z-context-menu')

    expect(hoverLayerZ).toBeGreaterThan(1000)
    expect(hoverLayerZ).toBeLessThan(panelActionMenuZ)
    expect(hoverLayerZ).toBeLessThan(contextMenuZ)
    expect(hoverActionsCss).toMatch(/\.hover-action-layer\s*{[^}]*z-index:\s*var\(--z-hover-action-layer\);/s)
    expect(fieldDictationCss).toMatch(/\.field-dictation-popover\s*{[^}]*position:\s*fixed;[^}]*z-index:\s*var\(--z-hover-action-layer,\s*1400\);[^}]*background:\s*var\(--panel,\s*#[0-9a-fA-F]{6}\);/s)
  })

  it('sizes the toolbar dictation mic like its toolbar neighbours and keeps it in the scrolling row, not sticky over neighbours', () => {
    expect(fieldDictationCss).toMatch(/\.markdown-toolbar-dictation \.field-dictation-anchor\s*{[^}]*width:\s*var\(--button-toolbar-size\);[^}]*height:\s*var\(--button-toolbar-size\);/s)
    expect(fieldDictationCss).toMatch(/\.markdown-toolbar-dictation\s*{[^}]*flex:\s*0 0 auto;/s)
    expect(fieldDictationCss).not.toMatch(/\.markdown-toolbar-dictation\s*{[^}]*position:\s*sticky/s)
  })

  it('keeps the whole app grid flush to the screen edge', () => {
    const rootAppShellRule = themeCss.match(/\.app-shell\s*{[^}]*}/s)?.[0] ?? ''
    expect(themeCss).not.toContain('--app-bottom-edge-padding')
    expect(rootAppShellRule).not.toMatch(/padding-bottom\s*:/)
  })

  it('keeps outer panel wrappers flush while scrollable interiors keep end padding', () => {
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-panel\s*{[^}]*padding:\s*0;[^}]*overflow:\s*hidden;/s)
    expect(themeCss).toMatch(/\.sidebar\s*{[^}]*--sidebar-inline-inset:\s*[^;]+;/s)
    expect(sidebarCss).toMatch(/\.sidebar nav\s*{[^}]*--sidebar-component-edge-gap:\s*[^;]+;[^}]*box-sizing:\s*border-box;[^}]*padding:\s*0 var\(--sidebar-inline-inset\) var\(--sidebar-component-edge-gap\);[^}]*overflow-y:\s*auto;[^}]*scroll-padding-bottom:\s*var\(--sidebar-component-edge-gap\);/s)
  })

  it('keeps sublist action buttons on the shared action button role', () => {
    expect(formsFieldsCss).toMatch(/\.related-list-header-actions > \.list-create-button,[^}]*\.related-list-header-actions > \.dock-list-select-toggle,[^}]*\.related-list-header-actions > \.list-filter-button\s*{[^}]*flex:\s*0 0 var\(--button-action-size\);[^}]*width:\s*var\(--button-action-size\);[^}]*max-width:\s*var\(--button-action-size\);[^}]*height:\s*var\(--button-action-size\);[^}]*max-height:\s*var\(--button-action-size\);[^}]*padding:\s*0;/s)
  })

  it('keeps horizontal dividers to one physical pixel', () => {
    expect(allCss).not.toMatch(/border-(?:top|bottom):\s*[2-9]px\b/)
    expect(allCss).toMatch(/\.dock-row\.dock-row-drop-before:not\(\.dock-row-disabled\)::before,[^{}]*\{[^{}]*height:\s*1px;/s)
    expect(allCss).toMatch(/\.prompt-queue-item\[data-drop-target="before"\]::before,[^{}]*\{[^{}]*height:\s*1px;/s)
    expect(themeCss).toMatch(/--button-border-width:\s*1px;/)
    expect(allCss).toMatch(/\.button-tab\s*{[^{}]*border-bottom:\s*var\(--button-border-width\) solid transparent;/s)
  })

  it('suppresses the selected underline only for workspace tab headers', () => {
    expect(allCss).toMatch(/\.button-tab\.button-selected,\s*\.button-tab\.active\s*{[^{}]*border-bottom-color:\s*var\(--button-selected-border\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab \.button-tab,[^{}]*\.workspace-tab \.button-tab\.active\s*{[^{}]*border-bottom-color:\s*transparent;[^{}]*color:\s*inherit;/s)
  })

  it('keeps workspace tab icons from shrinking when tab labels truncate', () => {
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-icon\s*{[^{}]*flex:\s*0 0 var\(--icon-inline-size\);[^{}]*width:\s*var\(--icon-inline-size\);[^{}]*height:\s*var\(--icon-inline-size\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-icon :is\(svg, \.lucide\)\s*{[^{}]*flex:\s*0 0 auto;[^{}]*width:\s*var\(--icon-inline-size\);[^{}]*height:\s*var\(--icon-inline-size\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab button:first-child\s*{[^{}]*flex:\s*1 1 auto;[^{}]*justify-content:\s*flex-start;[^{}]*padding-inline-end:\s*calc\(var\(--density-field-gap\) \/ 2\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-label\s*{[^{}]*min-width:\s*0;[^{}]*overflow:\s*hidden;[^{}]*text-overflow:\s*ellipsis;[^{}]*white-space:\s*nowrap;/s)
    expect(allCss).not.toMatch(/\.workspace-tab\s+span\s*,/)
  })

  it('keeps close buttons visible when a small workspace tab set fits the group', () => {
    // No tab has a minimum width; a tab is as wide as its title, icon, padding and close button (up to max-width).
    expect(workspaceTabsCss).not.toMatch(/\.workspace-tab(?:\.active)?\s*{[^{}]*min-width/s)
    expect(workspaceTabsCss).not.toMatch(/data-fit-tabs[^{]*{[^{}]*min-width|data-single-tab[^{]*{[^{}]*min-width/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab\s*{[^{}]*flex:\s*0 0 auto;[^{}]*max-width:\s*240px;/s)
    // A group with few tabs still fills the strip.
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-scroll-host\[data-fit-tabs='true'\] \.workspace-tab\s*{[^{}]*flex:\s*1 1 auto;[^{}]*max-width:\s*none;/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab\[data-single-tab='true'\]\s*{[^{}]*flex:\s*1 1 auto;[^{}]*max-width:\s*none;/s)
    // The close X is anchored at the tab's right edge: placed absolutely, its right side at the measured tab edge, even for a stretched tab.
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-close-layer \.workspace-tab-close\s*{\s*position:\s*absolute;/)
    expect(readFileSync(resolve(__dirname, '../components/WorkspaceTabs.tsx'), 'utf8')).toContain('left: `calc(${edge.right}px - var(--workspace-tab-close-size))`')
    // A11-1: the close buttons sit in the layer over the strip; each tab keeps room for its button.
    expect(workspaceTabsCss).toMatch(/\.workspace-tab\s*{[^{}]*--workspace-tab-close-size:\s*var\(--button-inline-size\);[^{}]*padding-inline-end:\s*var\(--workspace-tab-close-size\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-close-layer \.workspace-tab-close\s*{[^{}]*justify-content:\s*center;[^{}]*width:\s*var\(--workspace-tab-close-size\);[^{}]*padding-inline:\s*0;/s)
  })

  it('does not use old object detail class names as layout hooks', () => {
    for (const selector of ['.task-detail', '.note-detail-form', '.transcript-detail', '.date-detail', '.calendar-panel', '.git-history-panel']) {
      expect(rulesForSelector(selector)).toEqual([])
    }
  })

  it('keeps object-specific classes out of spacing and scroll rules', () => {
    const layoutProperties = /(?:^|[;\s])(?:display|grid|grid-template(?:-[\w-]+)?|gap|height|min-height|max-height|overflow(?:-[\w-]+)?|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|scrollbar(?:-[\w-]+)?|scroll-padding(?:-[\w-]+)?)\s*:/m
    for (const selector of ['.page-detail']) {
      for (const rule of rulesForSelector(selector)) {
        expect(rule).not.toMatch(layoutProperties)
      }
    }
  })

  it('vertically centers mixed object field rows through shared controls', () => {
    expect(formsFieldsCss).toMatch(/\.form-field-grid\s*{[^}]*align-items:\s*center;/s)
    expect(formsFieldsCss).toMatch(/\.form-field-grid > \.array-reference-field\s*{[^}]*display:\s*inline-grid;/s)
    expect(referenceArrayCss).toMatch(/\.form-field-grid > \.array-reference-field\.object-reference-field,[^{}]*\.object-form \.array-reference-field\.object-reference-field\s*{[^}]*--object-reference-chip-chrome:\s*calc\(var\(--density-input-height\) - 2px\);[^}]*--object-reference-set-width:\s*min\(100%,\s*var\(--object-reference-measured-width,\s*18ch\)\);[^}]*display:\s*inline-flex;[^}]*flex:\s*0 0 var\(--object-reference-set-width\);[^}]*width:\s*var\(--object-reference-set-width\);[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s)
    expect(referenceArrayCss).toMatch(/\.object-reference-field \.array-reference-editor\s*{[^}]*display:\s*inline-flex;[^}]*flex:\s*0 0 auto;[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s)
    expect(referenceArrayCss).toMatch(/\.form-field-grid > \.array-reference-field\.object-reference-field \.object-reference-set-input,[^{}]*\.object-form \.array-reference-field\.object-reference-field \.object-reference-set-input\s*{[^}]*display:\s*inline-flex;[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s)
    expect(referenceArrayCss).toMatch(/\.array-reference-chip-input:is\(\.has-items,\s*\.is-empty\) input\s*{[^}]*width:\s*0;[^}]*height:\s*0;[^}]*pointer-events:\s*none;/s)
    expect(referenceArrayCss).toMatch(/\.object-reference-set-placeholder\s*{[^}]*color:\s*var\(--field-placeholder\);[^}]*white-space:\s*nowrap;/s)
    expect(fieldControlsCss).toMatch(/\.object-form \.schema-field:not\(\.schema-field-full\):not\(:has\(textarea\)\):not\(:has\(\.array-reference-chip-input\)\) \.dictatable-control,\s*\.object-form \.schema-field:not\(\.schema-field-full\):not\(:has\(textarea\)\):not\(:has\(\.array-reference-chip-input\)\) \.schema-icon-control\s*{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;/s)
    expect(fieldControlsCss).toMatch(/\.object-form \.schema-field:not\(\.schema-field-full\):not\(:has\(textarea\)\):not\(:has\(\.array-reference-chip-input\)\) \.schema-icon-control input:not\(\[type="date"\]\)\s*{[^}]*min-width:\s*8ch;/s)
    expect(fieldControlsCss).toMatch(/\.object-form \.schema-field:not\(\.schema-field-full\):not\(:has\(textarea\)\):not\(:has\(\.array-reference-chip-input\)\) \.schema-icon-control select\s*{[^}]*min-width:\s*3ch;/s)
    expect(fieldControlsCss).toMatch(/\.form-field-grid > \.schema-field\.schema-field-full,\s*\.object-form \.schema-field\.schema-field-full,\s*\.object-form \.schema-field\.schema-field-full:has\(textarea\)\s*{[^}]*flex:\s*1 0 100%;[^}]*width:\s*100%;/s)
    expect(fieldControlsCss).toMatch(/\.form-field-grid > \.schema-field\.schema-field-full :is\(\.dictatable-control, \.schema-icon-control\),\s*\.object-form \.schema-field\.schema-field-full :is\(\.dictatable-control, \.schema-icon-control\)\s*{[^}]*display:\s*flex;[^}]*width:\s*100%;/s)
    expect(fieldControlsCss).toMatch(/\.form-field-grid > \.schema-field\.schema-field-full \.schema-icon-control :is\(input:not\(\[type="date"\]\), select\),\s*\.form-field-grid > \.schema-field\.schema-field-full textarea,[^}]*{[^}]*flex:\s*1 1 auto;[^}]*width:\s*100%;/s)
    expect(fieldControlsCss).toMatch(/\.date-picker-control\s*{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;/s)
    expect(fieldControlsCss).toMatch(/\.date-picker-control input\[type="date"\]\s*{[^}]*min-height:\s*var\(--density-input-height,\s*38px\);[^}]*padding-block:\s*0;[^}]*line-height:\s*normal;/s)
    expect(fieldControlsCss).toMatch(/\.date-picker-control input\[type="date"\]::-webkit-datetime-edit,\s*\.date-picker-control input\[type="date"\]::-webkit-datetime-edit-fields-wrapper\s*{[^}]*padding-block:\s*0;[^}]*line-height:\s*normal;/s)
    expect(fieldControlsCss).toMatch(/\.array-reference-chip-input\s*{[^}]*min-height:\s*var\(--density-input-height\);[^}]*padding:\s*var\(--space-1\) 0;/s)
    expect(fieldControlsCss).toMatch(/\.array-reference-chip-input input\s*{[^}]*min-height:\s*var\(--density-input-height\);[^}]*padding:\s*var\(--space-1-5\) var\(--space-0-5\);/s)
  })

  it('keeps text, textarea, and search fields on shared tokenized control chrome', () => {
    expect(themeCss).toMatch(/--field-bg:\s*color-mix\(/)
    expect(themeCss).toMatch(/--field-border:\s*#[0-9a-f]{6};/)
    expect(themeCss).toMatch(/--field-radius:\s*[^;]+;/)
    expect(themeCss).toMatch(/--field-focus-ring:[^;]*var\(--accent\)/)
    expect(fieldControlsCss).toMatch(/\.field-control\s*{[^}]*border:[^;]*var\(--field-border\);[^}]*border-radius:\s*var\(--field-radius\);[^}]*background:\s*var\(--field-bg\);/s)
    expect(fieldControlsCss).toMatch(/\.field-control:focus-within\s*{[^}]*border-color:\s*var\(--field-border-focus\);[^}]*background:\s*var\(--field-bg-focus\);[^}]*box-shadow:\s*var\(--field-focus-ring\);/s)
    expect(fieldControlsCss).toMatch(/\.text-input-control\s*{[^}]*min-height:\s*var\(--density-input-height\);[^}]*padding:\s*var\(--field-padding-block\) var\(--field-padding-inline\);/s)
    expect(fieldControlsCss).not.toMatch(/\.text-input-control,\s*\.search-input-control/)
    expect(fieldControlsCss).not.toMatch(/\.search-input-control\s*{[^}]*padding:\s*var\(--field-padding-block\) var\(--field-padding-inline\);/s)
    expect(fieldControlsCss).toMatch(/\.textarea-control\s*{[^}]*min-height:\s*var\(--textarea-min-height\);[^}]*padding:\s*calc\(var\(--field-padding-inline\) - var\(--space-0-5\)\) var\(--field-padding-inline\);/s)
    expect(formsFieldsCss).toMatch(/\.section-stack > \* \+ \*\s*{[^}]*border-top:\s*1px solid var\(--field-border\);/s)
  })

  it('keeps workspace group resizer as one visible divider with a wide hit target', () => {
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-groups\s*{[^}]*--workspace-group-resizer-width:\s*8px;[^}]*position:\s*relative;[^}]*grid-template-columns:\s*var\(--workspace-group-columns, minmax\(0, 1fr\)\);/s)
    expect(workspaceTabsCss).not.toMatch(/\.workspace-tabs\.has-right-group \.workspace-tab-groups\s*{[^}]*var\(--workspace-group-resizer-width\)/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-group-resizer\s*{[^}]*position:\s*absolute;[^}]*inset-inline-start:\s*var\(--workspace-group-resizer-position, 50%\);[^}]*width:\s*var\(--workspace-group-resizer-width\);[^}]*background:\s*transparent;[^}]*transform:\s*translateX\(-50%\);/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-group-resizer::after\s*{[^}]*inset-inline-start:\s*50%;[^}]*width:\s*1px;/s)
    expect(workspaceTabsCss).toMatch(/\.app-shell\[data-device-class='ipad'\] \.workspace-tab-groups\s*{[^}]*--workspace-group-resizer-width:\s*16px;/s)
    expect(workspaceTabsCss).not.toMatch(/\.workspace-group-resizer\s*{[^}]*margin-inline:\s*-4px/s)
  })

  it('aligns the row context and excerpt lines flush with the title, not indented like other small text', () => {
    const rule = /\.dock-row \.dock-row-context,\s*\.dock-row \.dock-row-excerpt\s*{([^}]*)}/.exec(dockListCss)
    expect(rule?.[1]).toMatch(/margin-inline-start:\s*0;/)
    expect(dockListCss).toMatch(/\.dock-row small\s*{[^}]*margin-inline-start:\s*var\(--space-1-5\);/s)
  })

  it('draws the selection-mode mark as a 16px box, not a line: the box outranks `.dock-row > span`, the mark centers its check in the on-accent color', () => {
    const box = /\.dock-row > \.dock-row-select-box,\s*\.dock-row-select-box\s*{([^}]*)}/.exec(dockListCss)
    expect(box?.[1]).toMatch(/display:\s*inline-flex;/)
    const mark = /\.dock-row-select-mark\s*{([^}]*)}/.exec(dockListCss)
    expect(mark?.[1]).toMatch(/display:\s*flex;/)
    expect(dockListCss).toMatch(/\.dock-row-select-box\[data-selected="true"\] \.dock-row-select-mark\s*{[^}]*color:\s*var\(--type-color-on-accent\);/)
    expect(mark?.[1]).toMatch(/width:\s*16px;/)
  })

  it('reserves icon room only when an icon precedes the field, and the chat top row uses the field gap', () => {
    expect(referencePickerCss).toMatch(/\.schema-icon-control > :where\(:not\(input, textarea, select\):first-child\) ~ :is\(input, textarea, select\)\s*{[^}]*padding-inline-start:/s)
    expect(referencePickerCss).not.toMatch(/^\.schema-icon-control :is\(input, textarea, select\)/m)
    expect(at(cssByFile, 'chat.css')).toMatch(/\.chat-panel-metadata-row\s*{[^}]*gap:\s*var\(--density-field-gap\);/s)
  })
})
