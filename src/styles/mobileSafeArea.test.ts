// @vitest-environment node
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from './testCssImports'

const css = readCssWithImports(resolve(__dirname, './mobile.css'))

describe('mobile safe-area scroll container styles', () => {
  it('defines shared mobile safe-area and scroll-end tokens', () => {
    expect(css).toContain('--mobile-safe-area-bottom: env(safe-area-inset-bottom, 0px)')
    expect(css).toContain('--mobile-safe-area-top: env(safe-area-inset-top, 0px)')
    expect(css).toContain('--mobile-visible-bottom-inset: var(--keyboard-height, 0px)')
    expect(css).toContain('--mobile-keyboard-transition-duration: var(--motion-panel)')
    expect(css).toContain('--mobile-scroll-end-inset: max(var(--mobile-visible-bottom-inset), var(--mobile-safe-area-bottom))')
    expect(css).toMatch(/--mobile-scroll-end-padding:\s*calc\(var\(--mobile-scroll-end-inset\) \+ [0-9.]+px\)/)
    expect(css).toContain('--mobile-scroll-inline-padding: var(--panel-content-inset)')
    expect(css).toContain('--mobile-scroll-start-padding: var(--panel-content-top)')
    expect(css).toContain('--screen-scroll-safe-bottom: var(--mobile-safe-area-bottom)')
    expect(css).toContain('--screen-scroll-keyboard-bottom: var(--mobile-visible-bottom-inset)')
    expect(css).toContain('--screen-scroll-end-padding: max(var(--screen-scroll-inset-bottom), var(--mobile-scroll-end-padding))')
    expect(css).toMatch(/--phone-menu-inset:\s*[^;]+;/)
    expect(css).toMatch(/--phone-menu-item-inset:\s*[^;]+;/)
  })

  it('applies end padding and scroll padding to shared page scroll containers', () => {
    for (const selector of ['.workspace-tab-panel', '.screen-scroll', '.messages', '.screen-subscroll[data-safe-area="true"]']) {
      expect(css).toContain(selector)
    }
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] :is\(\.screen-scroll, \.messages, \.screen-subscroll\[data-safe-area="true"\], \.phone-slide-menu-items\),\s*\.app-shell\[data-device-class="iphone"\] :is\(\.screen-scroll, \.messages, \.screen-subscroll\[data-safe-area="true"\], \.phone-slide-menu-items\)\s*{[^}]*scroll-padding-bottom:\s*var\(--mobile-scroll-end-padding\);/s)
    expect(css).toContain(
      'padding-bottom: max(var(--mobile-scroll-base-bottom-padding), var(--mobile-scroll-end-padding))',
    )
  })

  it('keeps raw and note text panels on the shared mobile screen-scroll padding path', () => {
    expect(css).not.toContain('panel-body-edge-to-edge')
    expect(css).not.toContain('screen-scroll-edge')
  })

  it('keeps mobile scrollview gutters inside the scroll containers', () => {
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.workspace-tab-panel,\s*\.app-shell\[data-device-class="iphone"\] \.workspace-tab-panel\s*{[^}]*padding:\s*0;/s)
    expect(css).toMatch(/body\.native-ios-chrome \.app-shell-phone \.workspace-tabs-phone > \.workspace-tab-panel\s*{[^}]*padding-bottom:\s*0;[^}]*scroll-padding-bottom:\s*0;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.workspace-tabs\.is-panel-expanded \.workspace-tab-panel\s*{[^}]*padding-top:\s*var\(--mobile-safe-area-top\);[^}]*scroll-padding-top:\s*var\(--mobile-safe-area-top\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] :is\(\.screen-scroll-tool\),\s*\.app-shell\[data-device-class="iphone"\] :is\(\.screen-scroll-tool\)\s*{[^}]*--mobile-scroll-base-bottom-padding:\s*14px;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] :is\(\.screen-scroll-scroll\),\s*\.app-shell\[data-device-class="iphone"\] :is\(\.screen-scroll-scroll\)\s*{[^}]*--mobile-scroll-base-bottom-padding:\s*12px;/s)
    expect(css).not.toMatch(/\.panel-body-tool\s*{[^}]*padding-top:\s*calc\(var\(--mobile-scroll-start-padding\) \+ var\(--density-touch-target/s)
    expect(css).not.toContain('body.native-ios-chrome .app-shell-phone .panel-body-tool')
    expect(css).not.toContain('thread-switcher')
    expect(css).not.toContain('.panel-body-history')
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.panel-body-fit-content,\s*\.app-shell\[data-device-class="iphone"\] \.panel-body-fit-content\s*{[^}]*scroll-padding-bottom:\s*0;[^}]*overflow-y:\s*visible;[^}]*align-self:\s*start;[^}]*height:\s*auto;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.panel-list-content-calendar,\s*\.app-shell\[data-device-class="iphone"\] \.panel-list-content-calendar\s*{[^}]*--calendar-panel-content-gap:\s*4px;[^}]*--calendar-grid-start-gap:\s*0px;[^}]*overflow-y:\s*visible;/s)
    expect(css).not.toContain('.calendar-scroll-end-spacer')
    expect(css).not.toContain('panel-list-content-own-scroll')
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.panel-list-content-calendar \.calendar-grid,\s*\.app-shell\[data-device-class="iphone"\] \.panel-list-content-calendar \.calendar-grid\s*{[^}]*overflow:\s*visible;/s)
    expect(css).not.toContain('--history-panel-header-clearance')
  })

  it('gives the iPhone chat panel a definite height for bottom-pinned composer layout', () => {
    expect(css).toMatch(/\.app-shell-phone \.workspace-tabs-phone > \.workspace-tab-panel\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);[^}]*height:\s*100%;[^}]*overflow-y:\s*hidden;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.workspace-tabs-phone > \.workspace-tab-panel > \.active-chat-panel,[^{]*\.app-shell\[data-device-class="iphone"\] \.workspace-tabs-phone > \.workspace-tab-panel > \.panel-swipe-preview > \.active-chat-panel\s*{[^}]*min-height:\s*0;[^}]*height:\s*100%;/s)
  })

  it('can suppress the post-swipe phone panel entry animation', () => {
    expect(css).toMatch(/\.app-shell-phone \.workspace-tabs-phone\[data-phone-panel-motion="none"\] > \.workspace-tab-panel\.motion-phone-panel\s*{[^}]*animation:\s*none;/s)
  })

  it('keeps mobile safe-area selectors role-based instead of panel-name-based', () => {
    for (const forbidden of ['.calendar-panel', '.date-detail', '.git-history-panel', '.raw-text-viewer', '.page-detail']) {
      expect(css).not.toContain(forbidden)
    }
    expect(css).toContain('.screen-scroll')
    expect(css).not.toMatch(/:is\([^)]*\.main-dock-list[^)]*\)\s*{[^}]*padding-bottom:/s)
  })

  it('keeps iPad tabs below the status bar and reserves a tab-strip slot for the sidebar toggle', () => {
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.main-area\s*{[^}]*padding-top:\s*var\(--mobile-safe-area-top\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\]\.sidebar-collapsed\s*{[^}]*grid-template-columns:\s*0 minmax\(0,\s*1fr\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.sidebar-collapse-button\s*{[^}]*top:\s*calc\(var\(--mobile-safe-area-top\) \+ 8px\);[^}]*inset-inline-start:\s*calc\(var\(--mobile-safe-area-left\) \+ var\(--scaled-sidebar-width,\s*var\(--sidebar-width,\s*160px\)\) \+ var\(--space-2\)\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\]\.sidebar-collapsed \.sidebar-collapse-button\s*{[^}]*inset-inline-start:\s*calc\(var\(--mobile-safe-area-left\) \+ var\(--space-2\)\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.workspace-tab-list\s*{[^}]*padding-inline-start:\s*0;/s)
    // The slot is on the non-scrolling host, so tabs scrolled along never slide under the toggle.
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.workspace-tab-group\[data-primary-workspace-group="true"\] \.workspace-tab-scroll-host\s*{[^}]*padding-inline-start:\s*calc\(var\(--density-touch-target\) \+ 18px\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.workspace-tab-group:not\(\[data-primary-workspace-group="true"\]\) \.workspace-tab-list\s*{[^}]*padding-inline-start:\s*14px;/s)
  })

  it('highlights sidebar buttons via keyboard :focus-visible always, but :hover only with a real pointer', () => {
    // On touch (iOS) both plain :focus and :hover stick after a tap, leaving the button stuck on
    // var(--panel-2). :focus-visible never matches a tap, so it stays unconditional; :hover must be
    // gated behind (hover: hover) so a touch tap doesn't leave a stuck highlight.
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.sidebar nav \.button-base:focus-visible:not\(:disabled\):not\(\.app-mode-toggle-button\.is-advanced\):not\(\.pin-window-button\.is-pinned\),\s*\.app-shell\[data-device-class="iphone"\] \.sidebar nav \.button-base:focus-visible:not\(:disabled\):not\(\.app-mode-toggle-button\.is-advanced\):not\(\.pin-window-button\.is-pinned\)\s*{[^}]*background:\s*var\(--panel-2\);/s)
    // The :hover variant lives inside an @media (hover: hover) block.
    expect(css).toMatch(/@media \(hover: hover\)\s*{[^@]*\.app-shell\[data-device-class="iphone"\] \.sidebar nav \.button-base:hover:not\(:disabled\)[^@]*background:\s*var\(--panel-2\);/s)
    // No sticky plain :focus highlight, and no ungated :hover highlight, on the sidebar buttons.
    expect(css).not.toMatch(/\.sidebar nav \.button-base:focus:not\(:disabled\)/)
  })

  it('preserves existing visual bottom padding when it is larger than the safe-area inset', () => {
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] :is\(\.messages\),\s*\.app-shell\[data-device-class="iphone"\] :is\(\.messages\)\s*{[^}]*--mobile-scroll-base-bottom-padding:\s*26px/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.active-chat-panel \.messages,\s*\.app-shell\[data-device-class="iphone"\] \.active-chat-panel \.messages\s*{[^}]*--mobile-scroll-base-bottom-padding:\s*var\(--screen-scroll-inset-bottom\)/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="ipad"\] \.active-chat-panel \.assistant-composer-shell,\s*\.app-shell\[data-device-class="iphone"\] \.active-chat-panel \.assistant-composer-shell\s*{[^}]*padding-bottom:\s*0;[^}]*padding-inline-end:\s*0;[^}]*padding-inline-start:\s*0;/s)
  })

  it('uses density tokens for mobile drawer and overflow control sizing', () => {
    expect(css).toContain('--phone-menu-touch-target: var(--density-touch-target)')
    expect(css).toMatch(/\.phone-slide-menu-items\s*{[^}]*padding:\s*\S+ var\(--phone-menu-inset\)/s)
    expect(css).toMatch(/\.phone-slide-menu-item\s*{[^}]*justify-content:\s*flex-start;[^}]*padding:\s*var\(--phone-menu-item-inset\);/s)
    expect(css).toMatch(/\.phone-slide-menu-item\s*{[^}]*min-height:\s*var\(--phone-menu-touch-target\)/s)
    expect(css).toMatch(/\.phone-slide-menu-new-button\s*{[^}]*width:\s*var\(--phone-menu-touch-target\)[^}]*height:\s*auto;[^}]*min-height:\s*var\(--phone-menu-touch-target\);[^}]*padding-block:\s*var\(--phone-menu-item-inset\)/s)
    expect(css).toMatch(/\.phone-overflow-item\s*{[^}]*min-height:\s*var\(--phone-overflow-row-height\)/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-title-row\s*{[^}]*min-height:\s*var\(--density-touch-target\)/s)
  })

  it('lays out the iPhone nav row as menu, left-aligned title, close, and overflow', () => {
    expect(css).toMatch(/\.phone-menu-trigger\s*{[^}]*inset-inline-start:\s*max\(env\(safe-area-inset-left,\s*0px\),\s*0px\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-title-row\s*{[^}]*justify-content:\s*flex-start;[^}]*padding:\s*0 var\(--space-1\) 0 calc\(var\(--button-nav-size\) \+ var\(--space-1\)\);/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-title-text\s*{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-action-bar\s*{[^}]*display:\s*inline-flex;[^}]*margin-inline-start:\s*auto;/s)
    expect(css).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-action-close-button\s*{[^}]*flex:\s*0 0 var\(--button-nav-size\);/s)
  })
})
