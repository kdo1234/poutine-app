// @vitest-environment node
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from './testCssImports'

const themeCss = readCssWithImports(resolve(__dirname, './theme.css'))
const workspaceCss = readCssWithImports(resolve(__dirname, './workspace-tabs.css'))
const panelCss = readCssWithImports(resolve(__dirname, './panels.css'))
const mobileCss = readCssWithImports(resolve(__dirname, './mobile.css'))

describe('panel margin ownership', () => {
  it('keeps screen placement on the workspace tab panel and content inset on panel bodies', () => {
    expect(themeCss).toMatch(/--panel-content-inset:\s*[^;]+;/)
    expect(themeCss).toMatch(/--panel-content-top:\s*[^;]+;/)
    expect(workspaceCss).toMatch(/\.workspace-tab-panel\s*{[^}]*padding:\s*0;/s)
    expect(panelCss).toMatch(/\.screen-scroll\s*{[^}]*padding-top:\s*var\(--screen-scroll-inset-top\);[^}]*padding-inline-start:\s*var\(--screen-scroll-inset-inline\);[^}]*padding-inline-end:\s*var\(--screen-scroll-inset-inline\);/s)
  })

  it('keeps list inner content flush and non-scrolling inside the shared panel body inset', () => {
    expect(panelCss).toMatch(/\.panel-body-list > \.main-dock-list,[^{]+\.panel-body-list > \.object-list-panel > \.inner-list-scroll\s*{[^}]*padding:\s*0;/s)
    expect(panelCss).toMatch(/\.panel-body-list > \.main-dock-list,\s*\.panel-body-list > \.object-list-panel > \.main-dock-list\s*{[^}]*overflow-y:\s*visible;/s)
  })

  it('keeps list toolbar spacing tied to dock row spacing', () => {
    const chatCss = readCssWithImports(resolve(__dirname, './chat.css'))
    const formsCss = readCssWithImports(resolve(__dirname, './forms-fields.css'))
    const dockListCss = readCssWithImports(resolve(__dirname, './dock-list.css'))
    expect(chatCss).toMatch(/\.dock-list-controls\s*{[^}]*margin-bottom:\s*var\(--dock-list-row-gap\b[^;]*\);/s)
    expect(formsCss).toMatch(/\.related-list,\s*\.dock-form-actions\s*{[^}]*gap:\s*var\(--dock-list-row-gap\b[^;]*\);/s)
    expect(dockListCss).toMatch(/\.related-list \.dock-list\s*{[^}]*gap:\s*var\(--dock-list-row-gap\b[^;]*\);/s)
  })

  it('keeps raw and note editor bodies on shared panel body insets', () => {
    expect(panelCss).not.toContain('.panel-body-edge-to-edge')
    expect(panelCss).not.toContain('.screen-scroll-edge')
    expect(panelCss).not.toMatch(/\.panel-body-raw,\s*\.panel-body-full-height-editor\s*{[^}]*padding-top:\s*0/s)
  })

  it('does not add a hidden native iPhone top clearance to tool panels', () => {
    expect(mobileCss).toMatch(/body\.native-ios-chrome \.app-shell-phone \.screen-scroll-tool\s*{[^}]*padding-bottom:\s*calc\(var\(--mobile-scroll-end-padding\)[^}]*}/s)
    expect(mobileCss).not.toMatch(/body\.native-ios-chrome \.app-shell-phone \.screen-scroll-tool\s*{[^}]*padding-top:/s)
    expect(mobileCss).not.toContain('body.native-ios-chrome .app-shell-phone .panel-body-tool')
  })
})
