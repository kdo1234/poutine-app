// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from './testCssImports'
import { at } from '../test/at';

const stylesDir = __dirname
const buttonsCss = readCssWithImports(resolve(__dirname, './buttons.css'))
const editorsDocsCss = readCssWithImports(resolve(__dirname, './editors-docs.css'))
const composerCss = readCssWithImports(resolve(__dirname, './composer.css'))
const fieldControlsCss = readCssWithImports(resolve(__dirname, './field-controls.css'))
const formsFieldsCss = readCssWithImports(resolve(__dirname, './forms-fields.css'))
const mobileCss = readCssWithImports(resolve(__dirname, './mobile.css'))
const phoneNavigationCss = readCssWithImports(resolve(__dirname, './phone-navigation.css'))
const popupsCss = readCssWithImports(resolve(__dirname, './popups.css'))
const referencePickerCss = readCssWithImports(resolve(__dirname, './reference-picker.css'))
const settingsPanelsCss = readCssWithImports(resolve(__dirname, './settings-panels.css'))
const sidebarCss = readCssWithImports(resolve(__dirname, './sidebar.css'))
const syncCss = readCssWithImports(resolve(__dirname, './sync.css'))
const objectPanelExtrasCss = readCssWithImports(resolve(__dirname, './object-panel-extras.css'))
const allCss = readdirSync(stylesDir)
  .filter((file) => file.endsWith('.css'))
  .map((file) => readCssWithImports(resolve(stylesDir, file)))
  .join('\n')
const rawCssByFile = Object.fromEntries(
  readdirSync(stylesDir)
    .filter((file) => file.endsWith('.css'))
    .map((file) => [file, readFileSync(resolve(stylesDir, file), 'utf8')]),
)

describe('density-aware UI styles', () => {
  it('keeps settings controls tied to density input height and semantic text sizing', () => {
    expect(editorsDocsCss).toMatch(/\.settings-field textarea\s*{[^}]*min-height:\s*var\(--density-input-height\)[^}]*font:\s*inherit/s)
    expect(editorsDocsCss).not.toMatch(/\.settings-field textarea\s*{[^}]*height:\s*38px/s)
    expect(editorsDocsCss).toMatch(/\.settings-section \.schema-icon-control input\s*{[^}]*min-height:\s*var\(--density-input-height\)[^}]*font-size:\s*var\(--type-body-size\)/s)
  })

  it('keeps mobile model rows tied to semantic text sizing and density height', () => {
    expect(mobileCss).toMatch(/\.mlx-model-name\s*{[^}]*font-size:\s*var\(--type-body-size\)/s)
    expect(buttonsCss).toMatch(/\.text-button,\s*\.button-text\s*{[^}]*min-height:\s*var\(--button-text-min-height\)/s)
    expect(mobileCss).toMatch(/\.mlx-model-actions \.text-button\s*{[^}]*width:\s*100%/s)
  })

  it('lets mobile MLX model row text wrap inside the panel', () => {
    expect(mobileCss).toMatch(/\.mlx-model-row\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto;[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(mobileCss).toMatch(/\.mlx-model-name\s*{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s)
    expect(mobileCss).toMatch(/\.mlx-model-id\s*{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('keeps mobile search input text from inheriting oversized control text', () => {
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="ipad"\] \.search-input,\s*\.app-shell\[data-device-class="iphone"\] \.search-input\s*{[^}]*font-size:\s*var\(--type-control-size\);[^}]*line-height:\s*var\(--type-line-single\);/s)
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="ipad"\] \.search-input input,\s*\.app-shell\[data-device-class="iphone"\] \.search-input input\s*{[^}]*height:\s*100%;[^}]*font-size:\s*inherit;[^}]*line-height:\s*normal;/s)
  })

  it('keeps native inputs inside shared field controls from inflating mobile field height', () => {
    expect(mobileCss).toMatch(/\.app-shell \.field-control :is\(input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), select\)\s*{[^}]*min-height:\s*calc\(var\(--density-input-height\) - \(var\(--field-padding-block\) \* 2\) - 2px\);/s)
  })

  it('routes fixed CSS font sizes through the text size scale variable', () => {
    for (const token of ['--type-body-size', '--type-control-size', '--type-display-size', '--type-code-size', '--type-badge-size']) {
      expect(allCss, token).toMatch(new RegExp(`${token}:\\s*calc\\([0-9.]+px \\* var\\(--app-font-scale\\)\\)`))
    }
    expect(allCss).toContain('--utility-heading-size: var(--type-section-title-size)')
    expect(allCss).toContain('--utility-body-size: var(--type-body-size)')
    expect(allCss).not.toMatch(/(?:^|[;\s{])font-size:\s*[0-9.]+px\b/)
    expect(allCss).not.toMatch(/--[\w-]*font-size:\s*[0-9.]+px\b/)
    expect(allCss).toContain('var(--app-font-scale)')
  })

  it('keeps component text styles on semantic typography tokens', () => {
    for (const [file, css] of Object.entries(rawCssByFile)) {
      const allowTokenDefinitions = file === 'density-tokens.css'
      if (!allowTokenDefinitions) {
        expect(css, file).not.toMatch(/font-size:\s*calc\([^)]+px\s*\*\s*var\(--app-font-scale\)\)/)
      }
      expect(css, file).not.toMatch(/font-size:\s*[0-9.]+em\b/)
      expect(css, file).not.toMatch(/font-size:\s*[0-9.]+rem\b/)
      expect(css, file).not.toMatch(/font-weight:\s*(?:300|400|500|600|650|700|750)\b/)
      expect(css, file).not.toMatch(/color:\s*#[0-9a-fA-F]{3,8}\b/)
      expect(css, file).not.toMatch(/--object-history-[\w-]*font-size:/)
      expect(css, file).not.toMatch(/--utility-(?:heading|body)-size:\s*calc\(/)
    }
  })

  it('keeps line-height values on semantic typography tokens', () => {
    const nativeControlAlignment = new Set([
      'date-picker.css',
      'density-tokens.css',
      'forms-fields.css',
      'object-history-transcript.css',
    ])
    const rawLineHeight = /(?:^|[;{\n])\s*line-height:\s*(?:1(?:\.05|\.1|\.15|\.2|\.25|\.3|\.35|\.4|\.45)?|normal|[0-9.]+px)\s*;/g

    for (const [file, css] of Object.entries(rawCssByFile)) {
      const matches = Array.from(css.matchAll(rawLineHeight), (match) => match[0])
      const unexpected = matches.filter((match) => !(nativeControlAlignment.has(file) && match.includes('normal')))
      expect(unexpected, file).toEqual([])
    }
  })

  it('keeps component text colors on semantic typography color tokens', () => {
    const rawTextColor = /color:\s*var\(--(?:text|text-soft|muted|muted-2|field-text|danger|danger-text)\)\s*;/g

    for (const [file, css] of Object.entries(rawCssByFile)) {
      if (file === 'theme.css') continue
      expect(Array.from(css.matchAll(rawTextColor), (match) => match[0]), file).toEqual([])
    }
  })

  it('keeps inherited font sizes limited to explicit browser-control inheritance', () => {
    const allowedInheritedFontSize = new Map([
      ['density-tokens.css', ['.search-input input']],
    ])

    for (const [file, css] of Object.entries(rawCssByFile)) {
      const matches = Array.from(css.matchAll(/([^{}]+)\{([^{}]*font-size:\s*inherit\s*;[^{}]*)\}/g), (match) => ({
        selector: at(match, 1).trim(),
        body: match[2],
      }))
      const allowedSelectors = allowedInheritedFontSize.get(file) ?? []
      const unexpected = matches.filter((match) => !allowedSelectors.some((selector) => match.selector.includes(selector)))
      expect(unexpected, file).toEqual([])
    }
  })

  it('keeps local type token definitions in approved token files', () => {
    const localTypeToken = /--[\w-]*(?:font-size|text-color):/g

    for (const [file, css] of Object.entries(rawCssByFile)) {
      expect(Array.from(css.matchAll(localTypeToken), (match) => match[0]), file).toEqual([])
    }
  })

  it('keeps letter spacing neutral except deliberate numeric code displays', () => {
    const allowedNonzeroLetterSpacing = new Map([
      ['sync.css', ['.sync-pair-code-input', '.sync-pairing-code-panel strong', '.sync-pairing-code-value']],
    ])

    for (const [file, css] of Object.entries(rawCssByFile)) {
      const matches = Array.from(css.matchAll(/([^{}]+)\{([^{}]*letter-spacing:\s*([^;]+);[^{}]*)\}/g), (match) => ({
        selector: at(match, 1).trim(),
        value: at(match, 3).trim(),
      }))
      const allowedSelectors = allowedNonzeroLetterSpacing.get(file) ?? []
      const unexpected = matches.filter((match) => match.value !== '0' && !allowedSelectors.some((selector) => match.selector.includes(selector)))
      expect(unexpected, file).toEqual([])
    }
  })

  it('keeps the iPhone pairing code popup inside the viewport', () => {
    expect(popupsCss).toMatch(/\.popup-backdrop\s*{[^}]*--popup-inset-top:\s*max\(var\(--space-3\),\s*var\(--mobile-safe-area-top,\s*env\(safe-area-inset-top\)\)\);[^}]*padding:\s*var\(--popup-inset-top\)[^;]*var\(--popup-inset-bottom\)[^;]*;/s)
    // The frame fits between the safe-area insets (UXIPAD: the palette grew under the status bar).
    expect(popupsCss).toMatch(/\.popup-frame\s*{[^}]*box-sizing:\s*border-box;[^}]*max-height:\s*calc\(100dvh - var\(--popup-inset-top, var\(--space-3\)\) - var\(--popup-inset-bottom, var\(--space-3\)\)\);[^}]*overflow:\s*auto;/s)
    expect(syncCss).toMatch(/\.sync-pair-code-input\s*{[^}]*box-sizing:\s*border-box;[^}]*inline-size:\s*100%;[^}]*min-width:\s*0;/s)
    expect(popupsCss).toContain('.popup-actions')
  })

  it('renders desktop reference picker popovers as opaque context-menu layers', () => {
    expect(referencePickerCss).toMatch(/\.reference-picker-popover\s*{[^}]*z-index:\s*var\(--z-context-menu,\s*2000\);[^}]*background:\s*var\(--panel,\s*#[0-9a-f]+\);/s)
  })

  it('uses platform role tokens for shared button and icon sizing', () => {
    expect(mobileCss).toMatch(/--button-inline-size:\s*[^;]+;/)
    expect(mobileCss).toMatch(/--icon-x-size:\s*[^;]+;/)
    // The touch density keeps the 44pt minimum touch target for action buttons.
    expect(mobileCss).toContain('--button-action-size: 44px')
    expect(sidebarCss).toMatch(/\.sidebar nav \.button-base svg,\s*\.sidebar nav a svg\s*{[^}]*width:\s*var\(--icon-nav-size\);[^}]*height:\s*var\(--icon-nav-size\);/s)
    expect(buttonsCss).toMatch(/\.button-icon-inline\s*{[^}]*width:\s*var\(--button-inline-size\);[^}]*height:\s*var\(--button-inline-size\);/s)
    expect(formsFieldsCss).toMatch(/\.schema-control-icon\s*{[^}]*top:\s*0;[^}]*bottom:\s*0;[^}]*width:\s*var\(--icon-inline-size\);[^}]*height:\s*auto;/s)
    expect(formsFieldsCss).toMatch(/\.schema-control-icon > svg\s*{[^}]*width:\s*var\(--icon-inline-size\);[^}]*height:\s*var\(--icon-inline-size\);/s)
    expect(buttonsCss).toMatch(/\.button-icon-action\s*{[^}]*width:\s*var\(--button-action-size\);[^}]*height:\s*var\(--button-action-size\);/s)
  })

  it('keeps iPhone left menu rows separated and left aligned', () => {
    expect(mobileCss).toMatch(/--phone-menu-row-gap:\s*[^;]+;/)
    expect(mobileCss).toMatch(/\.phone-slide-menu-items\s*{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*var\(--phone-menu-row-gap\);/s)
    expect(mobileCss).toMatch(/\.phone-slide-menu-item\s*{[^}]*justify-content:\s*flex-start;[^}]*justify-items:\s*start;/s)
    expect(mobileCss).toMatch(/\.phone-slide-menu-item-main\s*{[^}]*justify-content:\s*flex-start;/s)
    expect(mobileCss).toMatch(/\.phone-slide-menu-item-utility\s*{[^}]*justify-content:\s*flex-start;/s)
  })

  it('collapses the tabs overview grid to one column in narrow panels', () => {
    expect(phoneNavigationCss).toMatch(/\.panel-body-tabs-overview\s*{[^}]*container-type:\s*inline-size;[^}]*container-name:\s*tabs-overview-panel;/s)
    expect(phoneNavigationCss).toMatch(/\.phone-tab-overview-grid\s*{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s)
    expect(phoneNavigationCss).toMatch(/@container tabs-overview-panel \(max-width:\s*420px\)\s*{[^}]*\.phone-tab-overview-grid\s*{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s)
  })

  it('positions the calendar badge icon at the top right of the calendar icon', () => {
    const badgeRule = formsFieldsCss.match(/\.schema-calendar-badge-icon svg:last-child\s*{(?<body>[^}]*)}/s)?.groups?.body ?? ''
    expect(formsFieldsCss).toMatch(/\.schema-calendar-badge-icon\s*{[^}]*position:\s*relative;[^}]*display:\s*inline-block;/s)
    expect(formsFieldsCss).toMatch(/\.schema-calendar-badge-icon svg:first-child\s*{[^}]*display:\s*block;/s)
    expect(formsFieldsCss).not.toMatch(/\.schema-calendar-badge-icon svg\s*{/)
    expect(badgeRule).toContain('position: absolute;')
    expect(badgeRule).toMatch(/\btop:/)
    expect(badgeRule).toMatch(/\binset-inline-end:/)
    expect(badgeRule).not.toContain('margin-top')
    expect(badgeRule).not.toContain('margin-inline-end')
    expect(badgeRule).not.toContain('margin-bottom')
  })

  it('renders object panel checkbox fields inside shared field chrome', () => {
    expect(fieldControlsCss).toMatch(/\.object-form \.icon-checkbox-control\s*{[^}]*padding:\s*var\(--field-padding-block\) var\(--field-padding-inline\);[^}]*border:\s*1px solid var\(--field-border\);[^}]*border-radius:\s*var\(--field-radius\);[^}]*background:\s*var\(--field-bg\);/s)
    expect(fieldControlsCss).toMatch(/\.object-form \.icon-checkbox-control:focus-within\s*{[^}]*border-color:\s*var\(--field-border-focus\);[^}]*background:\s*var\(--field-bg-focus\);[^}]*box-shadow:\s*var\(--field-focus-ring\);/s)
    expect(fieldControlsCss).toMatch(/\.icon-checkbox-icon :is\(svg,\s*\.schema-field-icon\)\s*{[^}]*display:\s*block;[^}]*width:\s*var\(--icon-inline-size\);[^}]*height:\s*var\(--icon-inline-size\);/s)
  })

  it('binds metadata-grid key labels to the field-label typography role', () => {
    // The key is a field label, not a heading. Rendered as a bare <strong> it
    // inherited browser-default 700 bold at body size in primary color and read
    // louder than its value; it must ride the shared field-label tokens (muted,
    // meta size, section-title weight) like `.object-form label`.
    const labelRule = objectPanelExtrasCss.match(/\.metadata-grid > div > strong\s*{(?<body>[^}]*)}/s)?.groups?.body ?? ''
    expect(labelRule).toContain('font-size: var(--type-meta-size);')
    expect(labelRule).toContain('font-weight: var(--type-section-title-weight);')
    expect(labelRule).toContain('color: var(--type-color-muted);')
  })

  it('keeps project breadcrumb text clear of the absolute field icon', () => {
    expect(formsFieldsCss).toMatch(/\.project-breadcrumb-control\s*{[^}]*min-height:\s*var\(--density-input-height\);[^}]*padding:\s*var\(--field-padding-block\) var\(--field-padding-inline\);[^}]*padding-inline-start:\s*calc\(var\(--field-padding-inline\) \+ var\(--icon-inline-size\) \+ var\(--space-2\)\);/s)
    expect(formsFieldsCss).toMatch(/\.project-breadcrumb\s*{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;[^}]*overflow:\s*visible;/s)
    expect(formsFieldsCss).toMatch(/\.project-breadcrumb-segment\s*{[^}]*position:\s*relative;/s)
  })

  it('gives the Project line button a 44 pt touch target on iPad and iPhone only', () => {
    expect(formsFieldsCss).toMatch(/\.app-shell\[data-device-class="ipad"\] \.project-breadcrumb-part,\s*\.app-shell\[data-device-class="iphone"\] \.project-breadcrumb-part\s*{[^}]*min-height:\s*var\(--density-touch-target\);/s)
  })

  it('keeps backup grouping backgrounds borderless in settings', () => {
    const backupCardRule = settingsPanelsCss.match(/\.settings-backup-location-card\s*{(?<body>[^}]*)}/s)?.groups?.body ?? ''
    const backupRowRule = settingsPanelsCss.match(/\.git-repo-archive-row\s*{(?<body>[^}]*)}/s)?.groups?.body ?? ''
    expect(backupCardRule).toContain('background: var(--panel-2);')
    expect(backupCardRule).not.toMatch(/(?:^|;)\s*border(?:-(?:top|right|bottom|left))?:/)
    expect(backupRowRule).toContain('background: var(--panel-2);')
    expect(backupRowRule).not.toMatch(/(?:^|;)\s*border(?:-(?:top|right|bottom|left))?:/)
  })

  it('keeps security authentication settings aligned as one grouped control', () => {
    expect(settingsPanelsCss).toMatch(/\.settings-security-auth-row\s*{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*18px minmax\(0,\s*1fr\);[^}]*align-items:\s*center;[^}]*background:\s*var\(--panel-2\);/s)
    expect(settingsPanelsCss).toMatch(/\.settings-security-auth-copy\s*{[^}]*display:\s*grid;[^}]*gap:\s*var\(--space-0-5\);/s)
  })

  it('scales action button icons with action-sized buttons', () => {
    expect(formsFieldsCss).toMatch(/\.dock-list-controls > \.list-create-button :is\(svg, \.lucide\),[\s\S]*\.related-list-header-actions > \.list-filter-button :is\(svg, \.lucide\)\s*{[^}]*width:\s*var\(--icon-action-size\);[^}]*height:\s*var\(--icon-action-size\);/s)
    expect(formsFieldsCss).toMatch(/\.object-suggestion-yaml \.button-base svg,\s*\.object-suggestion-row-actions \.button-base svg\s*{[^}]*width:\s*var\(--icon-action-size\);[^}]*height:\s*var\(--icon-action-size\);/s)
    expect(buttonsCss).toMatch(/\.text-button-icon :is\(svg, \.lucide\)\s*{[^}]*width:\s*var\(--icon-action-size\);[^}]*height:\s*var\(--icon-action-size\);/s)
    expect(buttonsCss).toMatch(/\.button-base :is\(svg, \.lucide\),\s*\.button-menu-row :is\(svg, \.lucide\),\s*\.phone-overflow-item :is\(svg, \.lucide\)\s*{[^}]*color:\s*currentColor;[^}]*stroke-width:\s*var\(--button-current-icon-weight,\s*var\(--button-icon-weight\)\);/s)
    expect(buttonsCss).toMatch(/\.button-icon-action :is\(svg, \.lucide\)\s*{[^}]*width:\s*var\(--icon-action-size\);[^}]*height:\s*var\(--icon-action-size\);/s)
    expect(composerCss).toMatch(/\.dictation-panel \.button-base\s*{[^}]*position:\s*relative;/s)
    expect(referencePickerCss).toMatch(/\.reference-picker-sheet-close :is\(svg, \.lucide\)\s*{[^}]*width:\s*var\(--icon-action-size\);[^}]*height:\s*var\(--icon-action-size\);/s)
  })

  it('anchors mobile reference picker sheets to the keyboard-aware bottom inset', () => {
    expect(referencePickerCss).toMatch(/\.app-shell\[data-device-class="ipad"\] \.reference-picker,\s*\.app-shell\[data-device-class="iphone"\] \.reference-picker\s*{[^}]*inset:\s*auto var\(--mobile-safe-area-right\) var\(--mobile-scroll-end-inset\) var\(--mobile-safe-area-left\);[^}]*transition:\s*bottom var\(--mobile-keyboard-transition-duration\) var\(--motion-ease-standard\);/s)
  })

  it('keeps mobile input text on the semantic control role', () => {
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="ipad"\] :is\(input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), select\),\s*\.app-shell\[data-device-class="iphone"\] :is\(input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\), select\)\s*{[^}]*font-size:\s*var\(--type-control-size\);/s)
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="ipad"\] textarea,\s*\.app-shell\[data-device-class="iphone"\] textarea\s*{[^}]*font-size:\s*var\(--type-control-size\);/s)
  })
})
