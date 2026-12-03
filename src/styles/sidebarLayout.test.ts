// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const sidebarCss = readFileSync(resolve(__dirname, './sidebar.css'), 'utf8')
const sidebarSettingsCss = readFileSync(resolve(__dirname, './sidebar-settings.css'), 'utf8')
const themeCss = readFileSync(resolve(__dirname, './theme.css'), 'utf8')

describe('sidebar layout styles', () => {
  it('drops the Mac traffic-light inset above the brand on Windows and Linux', () => {
    expect(themeCss).toMatch(/\.sidebar\s*{[^}]*padding:\s*var\(--sidebar-top-inset,\s*58px\)\s+0\s+0;/s)
    expect(sidebarCss).toMatch(/\.app-shell\[data-device-class="linux"\],\s*\.app-shell\[data-device-class="windows"\]\s*{[^}]*--sidebar-top-inset:\s*var\(--space-3\);/s)
    expect(sidebarCss).toMatch(/\.sidebar-collapse-button\s*{[^}]*top:\s*calc\(var\(--sidebar-top-inset,\s*58px\)\s*\+\s*4px\);/s)
  })

  it('keeps the footer controls aligned to the normal sidebar row gap', () => {
    expect(sidebarSettingsCss).toMatch(/\.sidebar-footer-controls\s*{[^}]*margin-top:\s*0;[^}]*padding-top:\s*0;/s)
  })

  it('uses the same sidebar badge primitive for build and branch rows', () => {
    expect(sidebarCss).toMatch(/\.window-branch-badge\s*{[^}]*font-size:\s*var\(--type-caption-size\);[^}]*line-height:\s*var\(--type-line-tight\);/s)
    expect(sidebarSettingsCss).not.toContain('.sidebar-build-mode-button')
  })

  it('lets the footer model name shrink to the status card width, then cuts it to one line with an ellipsis (A11-11)', () => {
    expect(sidebarSettingsCss).toMatch(/\.usage\s*{[^}]*min-width:\s*0;/s)
    expect(sidebarSettingsCss).toMatch(/\.usage\s*{[^}]*background:\s*var\(--panel-3\)/s)
    expect(sidebarSettingsCss).not.toMatch(/\.usage\s*{[^}]*border:\s*1px/s)
    expect(sidebarSettingsCss).toMatch(/\.usage-summary\s*{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s)
    expect(sidebarSettingsCss).toMatch(/\.usage-model-name\s*{[^}]*display:\s*block;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s)
    expect(sidebarSettingsCss).toMatch(/\.sidebar-vault-switcher-name\s*{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s)
  })

  it('moves a utility row to full width before its label would clip at a large text size, and wraps a longer one (A11-11)', () => {
    expect(sidebarCss).toMatch(/\.nav-utility-row\s*{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*calc\(var\(--type-row-title-size\)/s)
    expect(sidebarCss).toMatch(/\.sidebar nav \.nav-utility-row \.button-base > span\s*{[^}]*white-space:\s*normal;/s)
  })

  it('keeps sidebar buttons left aligned and create buttons row-height matched', () => {
    expect(sidebarCss).toMatch(/\.nav-item\s*{[^}]*--sidebar-nav-button-height:\s*max\(var\(--button-text-min-height\),\s*calc\(var\(--type-row-title-size\) \* var\(--type-line-tight\)/s)
    expect(sidebarCss).toMatch(/\.sidebar nav a,\s*\.sidebar nav \.button-base\s*{[^}]*justify-content:\s*flex-start;/s)
    expect(sidebarCss).toMatch(/\.sidebar nav \.sidebar-app-mode-row \.button-base\s*{[^}]*justify-content:\s*center;[^}]*padding-inline:\s*0;/s)
    expect(sidebarCss).toMatch(/\.nav-primary \.nav-item > \.button-base:first-child\s*{[^}]*height:\s*var\(--sidebar-nav-button-height\);[^}]*min-height:\s*var\(--sidebar-nav-button-height\);/s)
    expect(sidebarCss).toMatch(/\.sidebar nav \.nav-new-button\s*{[^}]*width:\s*var\(--sidebar-nav-button-height\);[^}]*min-width:\s*var\(--sidebar-nav-button-height\);[^}]*height:\s*var\(--sidebar-nav-button-height\);[^}]*min-height:\s*var\(--sidebar-nav-button-height\);/s)
    expect(sidebarCss).toMatch(/\.app-mode-icon\s*{[^}]*width:\s*var\(--icon-nav-size\);[^}]*height:\s*var\(--icon-nav-size\);[^}]*flex:\s*0 0 var\(--icon-nav-size\);/s)
  })
})
