// @vitest-environment node
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports, readNumericDeclaration } from './testCssImports'

const chatCss = readCssWithImports(resolve(__dirname, './chat.css'))
const buttonsCss = readCssWithImports(resolve(__dirname, './buttons.css'))
const composerCss = readCssWithImports(resolve(__dirname, './composer.css'))
const formsFieldsCss = readCssWithImports(resolve(__dirname, './forms-fields.css'))
const messagesCss = readCssWithImports(resolve(__dirname, './messages.css'))
const mobileCss = readCssWithImports(resolve(__dirname, './mobile.css'))
const panelsCss = readCssWithImports(resolve(__dirname, './panels.css'))
const sidebarSettingsCss = readCssWithImports(resolve(__dirname, './sidebar-settings.css'))
const themeCss = readCssWithImports(resolve(__dirname, './theme.css'))
const utilityPanelShellCss = readCssWithImports(resolve(__dirname, './utility-panel-shell.css'))
const workspaceTabsCss = readCssWithImports(resolve(__dirname, './workspace-tabs.css'))

describe('chat panel layout css', () => {
  it('anchors the composer footer to the bottom of the active chat panel', () => {
    expect(chatCss).toMatch(/\.active-chat-panel \.panel-body,\s*\.active-chat-panel \.active-chat-keyboard-panel,\s*\.active-chat-panel \.assistant-thread\s*{[^}]*display:\s*grid;[^}]*min-height:\s*0;/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.panel-body\s*{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\);/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.panel-body\s*{[^}]*row-gap:\s*var\(--density-field-gap\);/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.active-chat-keyboard-panel,\s*\.active-chat-panel \.assistant-thread\s*{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.panel-body-chat,\s*\.active-chat-panel \.active-chat-keyboard-panel,\s*\.active-chat-panel \.assistant-thread\s*{[^}]*height:\s*100%;/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.panel-body-chat\s*{[^}]*grid-row:\s*2;/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.assistant-thread-viewport\s*{[^}]*display:\s*grid;[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\) auto;[^}]*height:\s*100%;[^}]*min-height:\s*0;/s)
    expect(sidebarSettingsCss).toMatch(/\.active-chat-panel\s*{[^}]*height:\s*100%;/s)
    expect(messagesCss).toMatch(/\.assistant-viewport-footer\s*{[^}]*flex:\s*0 0 auto;[^}]*margin-top:\s*auto;/s)
    expect(messagesCss).toMatch(/\.active-chat-panel \.assistant-composer-shell\s*{[^}]*padding:\s*\S+ 0 var\(--screen-scroll-inset-inline\) 0;/s)
    expect(chatCss).toMatch(/\.assistant-thread-viewport\s*{[^}]*--chat-composer-footer-height:\s*0px;/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.messages\s*{[^}]*padding:\s*0 0 var\(--screen-scroll-end-padding\);/s)
    expect(chatCss).toMatch(/\.active-chat-panel \.messages\s*{[^}]*scroll-padding-bottom:\s*var\(--screen-scroll-end-padding\);/s)
    expect(chatCss).toMatch(/\.messages\s*{[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto;/s)
    expect(chatCss).toMatch(/\.chat-message-virtual-list\s*{[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(chatCss).toMatch(/\.chat-message-virtual-stage\s*{[^}]*position:\s*relative;[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(chatCss).toMatch(/\.chat-message-virtual-row\s*{[^}]*position:\s*absolute;[^}]*inset-inline-start:\s*0;[^}]*inset-inline-end:\s*0;[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(chatCss).toMatch(/\.chat-message-virtual-list:not\(\[data-virtualized="true"\]\) \.chat-message-virtual-row\s*{[^}]*position:\s*static;/s)
    expect(chatCss).not.toMatch(/\.active-chat-panel \.messages > :is\([^}]*\)\s*{[^}]*margin-inline-end:\s*var\(--screen-scroll-inset-inline\);/s)
  })

  it('sizes chat composer controls through composer role tokens', () => {
    expect(composerCss).toMatch(/\.composer\s*{[^}]*--composer-button-size:\s*var\(--button-inline-size\);[^}]*--composer-button-icon-size:\s*var\(--icon-inline-size\);/s)
    expect(composerCss).toMatch(/\.composer \.button-base\s*{[^}]*width:\s*var\(--composer-button-size\);[^}]*height:\s*var\(--composer-button-size\);/s)
    expect(composerCss).toMatch(/\.composer > \.button-base,\s*\.composer > \.composer-attach-button\s*{[^}]*position:\s*absolute;[^}]*bottom:\s*var\(--composer-button-edge\);/s)
    expect(composerCss).toMatch(/\.composer > \.composer-attach-button\s*{[^}]*inset-inline-start:\s*var\(--composer-button-edge\);/s)
    expect(composerCss).toMatch(/\.composer > \.button-base svg\s*{[^}]*width:\s*var\(--composer-button-icon-size\);[^}]*height:\s*var\(--composer-button-icon-size\);/s)
    expect(buttonsCss).toMatch(/\.button-borderless\s*{[^{}]*border-color:\s*transparent;[^{}]*background:\s*transparent;/s)
    expect(buttonsCss).toMatch(/@media \(hover:\s*hover\)\s*{[^@]*\.button-borderless:hover:not\(:disabled\)\s*{[^{}]*border-color:\s*transparent;[^{}]*background:\s*var\(--button-hover-bg\);/s)
    expect(buttonsCss).toMatch(/\.button-borderless:active:not\(:disabled\)\s*{[^{}]*border-color:\s*transparent;[^{}]*background:\s*var\(--button-active-bg\);/s)
    expect(buttonsCss).toMatch(/\.button-borderless\.button-no-sticky-focus:focus,\s*\.button-borderless\.button-no-sticky-focus:focus-visible\s*{[^{}]*border-color:\s*transparent;[^{}]*background:\s*transparent;/s)
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="ipad"\] \.composer,\s*\.app-shell\[data-device-class="iphone"\] \.composer\s*{[^}]*--composer-button-size:\s*var\(--button-action-size\);[^}]*--composer-button-icon-size:\s*var\(--icon-action-size\);/s)
  })

  it('keeps prompt queue border space without visible brown borders', () => {
    expect(messagesCss).toMatch(/\.prompt-queue-list\s*{[^}]*border:\s*1px solid transparent;/s)
    expect(messagesCss).toMatch(/\.prompt-queue-list\s*{[^}]*background:\s*var\(--bg-2\);/s)
    expect(messagesCss).toMatch(/\.prompt-queue-item\s*{[^}]*border-bottom:\s*1px solid transparent;/s)
    expect(messagesCss).toMatch(/\.prompt-queue-move-actions \.button-base,\s*\.prompt-queue-drag-handle,\s*\.prompt-queue-item > \.button-base:not\(\.prompt-queue-text\)\s*{[^}]*flex:\s*0 0 var\(--button-inline-size\);/s)
  })

  it('keeps chat scroll chevron buttons on a visible translucent circle that Reduce Transparency makes opaque', () => {
    expect(composerCss).toMatch(/\.chat-nav-button\s*{[^}]*border-color:\s*var\(--reduced-transparency-border,\s*color-mix\(in srgb,\s*var\(--button-border\) 72%,\s*transparent\)\);[^}]*background:\s*var\(--reduced-transparency-surface,\s*color-mix\(in srgb,\s*var\(--panel\) 72%,\s*transparent\)\);[^}]*backdrop-filter:\s*var\(--reduced-transparency-filter,\s*blur\(8px\)\);/s)
  })

  it('does not use intrinsic placeholder heights inside active chat messages', () => {
    expect(chatCss).toMatch(/\.active-chat-panel \.message\s*{[^}]*content-visibility:\s*visible;[^}]*contain-intrinsic-size:\s*none;/s)
  })

  it('keeps markdown list markers inside chat message content', () => {
    expect(chatCss).toMatch(/\.message \.markdown-text :is\(ul,\s*ol\)\s*{[^}]*box-sizing:\s*border-box;[^}]*max-width:\s*100%;[^}]*margin-inline-start:\s*0;[^}]*padding-inline-start:\s*1\.75em;[^}]*list-style-position:\s*outside;/s)
    expect(chatCss).toMatch(/\.message \.markdown-text li\s*{[^}]*padding-inline-start:\s*0\.15em;/s)
  })

  it('uses the composer field surface for inline linked-object editing', () => {
    expect(composerCss).toMatch(/\.composer\s*{[^}]*background:\s*var\(--field-bg\);/s)
    expect(composerCss).toMatch(/\.composer:focus-within\s*{[^}]*background:\s*var\(--field-bg-focus\);/s)
    expect(composerCss).toMatch(/\.composer-input-wrap\s*{[^}]*background:\s*var\(--field-bg\);/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editor\s*{[^}]*border-radius:\s*var\(--field-radius\);[^}]*background:\s*var\(--field-bg\);/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editor:focus-within\s*{[^}]*background:\s*var\(--field-bg-focus\);/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editor textarea\s*{[^}]*border-radius:\s*var\(--field-radius\);[^}]*background:\s*transparent;/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editor textarea:focus\s*{[^}]*background:\s*transparent;/s)
  })

  it('constrains chat linked-object chips to the message rail width', () => {
    expect(messagesCss).toMatch(/\.chat-linked-object-editable\s*{[^}]*min-width:\s*0;[^}]*width:\s*100%;[^}]*max-width:\s*min\(100%,\s*520px\);/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editable-row\s*{[^}]*min-width:\s*0;[^}]*width:\s*100%;[^}]*max-width:\s*100%;/s)
    expect(messagesCss).toMatch(/\.chat-linked-object-editable-row > \.chat-linked-object-chip\s*{[^}]*width:\s*100%;/s)
  })

  it('keeps the chat linked-object count in the shared header row', () => {
    expect(chatCss).not.toMatch(/\.chat-panel-action-cluster/)
    expect(mobileCss).toMatch(/\.app-shell\[data-device-class="iphone"\] \.phone-title-row > \.shared-panel-header-trailing\s*{[^}]*margin-inline-start:\s*auto;/s)
  })

  it('keeps context menus above chat composer controls', () => {
    const contextMenuZ = readNumericDeclaration(themeCss, '.app-shell', '--z-context-menu')
    const composerFooterZ = readNumericDeclaration(messagesCss, '.assistant-viewport-footer', 'z-index')
    const promptQueueZ = readNumericDeclaration(messagesCss, '.prompt-queue', 'z-index')
    const promptQueuePopoverZ = readNumericDeclaration(messagesCss, '.prompt-queue-full-text-popover', 'z-index')

    expect(chatCss).toMatch(/\.chat-context-menu\s*{[^}]*z-index:\s*var\(--z-context-menu,\s*2000\);/s)
    expect(chatCss).toMatch(/\.chat-context-menu\s*{[^}]*justify-self:\s*start;[^}]*width:\s*max-content;/s)
    expect(chatCss).toMatch(/\.chat-context-menu \.button-menu-row\s*{[^}]*grid-template-columns:\s*minmax\(max-content,\s*auto\);/s)
    expect(chatCss).toMatch(/\.chat-context-menu \.button-menu-row:has\(\.menu-item-icon\)\s*{[^}]*grid-template-columns:\s*var\(--button-inline-size\) minmax\(max-content,\s*auto\);/s)
    expect(chatCss).toMatch(/\.chat-context-menu \.menu-item-label\s*{[^}]*min-width:\s*max-content;/s)
    expect(workspaceTabsCss).toMatch(/\.workspace-tab-context-menu\s*{[^}]*z-index:\s*var\(--z-context-menu,\s*2000\);/s)
    expect(contextMenuZ).toBeGreaterThan(composerFooterZ)
    expect(contextMenuZ).toBeGreaterThan(promptQueueZ)
    expect(contextMenuZ).toBeGreaterThan(promptQueuePopoverZ)
  })

  it('keeps panel action overflow menus above markdown editor layers', () => {
    const actionMenuZ = readNumericDeclaration(themeCss, '.app-shell', '--z-panel-action-menu')
    const actionMenuAnchorZ = readNumericDeclaration(themeCss, '.app-shell', '--z-panel-action-menu-anchor')
    const markdownPopupZ = 1301
    const contextMenuZ = readNumericDeclaration(themeCss, '.app-shell', '--z-context-menu')

    expect(mobileCss).toMatch(/\.phone-action-overflow-menu\s*{[^}]*z-index:\s*var\(--z-panel-action-menu\);/s)
    expect(mobileCss).not.toMatch(/(?<![\w-])\.panel-overflow-anchor\s*\{/)
    expect(mobileCss).not.toMatch(/--panel-overflow-anchor-reserve/)
    expect(mobileCss).toMatch(/body\.native-ios-chrome \.native-panel-overflow-anchor\s*{[^}]*z-index:\s*var\(--z-panel-action-menu-anchor\);/s)
    expect(actionMenuZ).toBeGreaterThan(markdownPopupZ)
    expect(actionMenuAnchorZ).toBeGreaterThan(markdownPopupZ)
    expect(actionMenuZ).toBeLessThan(contextMenuZ)
  })

  it('uses the shared dock list row spacing for chat list items', () => {
    expect(panelsCss).toMatch(/\.object-list-panel\s*{[^}]*--dock-list-row-gap:\s*[^;]+;/s)
    expect(panelsCss).toMatch(/\.panel-body-list\s*{[^}]*--dock-list-row-gap:\s*[^;]+;/s)
    expect(panelsCss).toMatch(/\.dock-list\s*{[^}]*gap:\s*var\(--dock-list-row-gap\b[^;]*\);/s)
    expect(chatCss).toMatch(/\.dock-list-controls\s*{[^}]*margin-bottom:\s*var\(--dock-list-row-gap\b[^;]*\);/s)
    expect(chatCss).not.toContain('thread-switcher')
    expect(chatCss).not.toContain('chat-search-results')
  })

  it('gates dock row hover fill to hover-capable pointers', () => {
    expect(chatCss).toMatch(/@media \(hover:\s*hover\)\s*{[^@]*\.dock-row:hover:not\(\.dock-row-disabled\)\s*{[^{}]*background:\s*var\(--chat-row-hover-bg\);/s)
    expect(chatCss.replace(/@media \(hover:\s*hover\)\s*{[^@]*\.dock-row:hover:not\(\.dock-row-disabled\)\s*{[^{}]*}[^@]*}/s, '')).not.toMatch(/\.dock-row:hover:not\(\.dock-row-disabled\)\s*{[^{}]*background:\s*var\(--chat-row-hover-bg\);/s)
  })

  it('keeps search input clear buttons on the same row as the typed text', () => {
    expect(chatCss).toMatch(/\.search-input-control\s*{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*flex-wrap:\s*nowrap;[^}]*width:\s*100%;/s)
    expect(chatCss).toMatch(/\.search-input input\s*{[^}]*flex:\s*1 1 0;[^}]*width:\s*100%;[^}]*min-width:\s*0;/s)
    expect(chatCss).toMatch(/\.search-input-clear\s*{[^}]*flex:\s*0 0 auto;[^}]*align-self:\s*center;/s)
    expect(buttonsCss).toMatch(/\.button-icon-inline\.button-x:not\(\.button-chip\) :is\(svg, \.lucide\)\s*{[^}]*width:\s*var\(--icon-x-size\);[^}]*height:\s*var\(--icon-x-size\);/s)
    expect(chatCss).not.toContain('::-webkit-search-cancel-button')
    expect(chatCss).not.toMatch(/\.search-input-clear :is\(svg, \.lucide\)/)
    expect(formsFieldsCss).not.toContain('related-task-filter')
    expect(formsFieldsCss).not.toMatch(/\.related-list-header-actions \.button-base\b/)
    expect(utilityPanelShellCss).not.toMatch(/\.related-list-header-actions \.button-base\b/)
    expect(formsFieldsCss).toContain('.related-list-header-actions > .button-base')
    expect(utilityPanelShellCss).toContain('.related-list-header-actions > .button-base')
  })

  it('lets the chat project filter use the remaining toolbar width', () => {
    // A zero basis never wraps, so the filter shrank to 27 pt beside the archive filter. A real basis wraps it to its own row first.
    expect(chatCss).toMatch(/\.dock-list-controls \.chat-project-filter\s*{[^}]*flex:\s*1 1 8rem;[^}]*min-width:\s*min\(8rem, 100%\);/s)
    expect(chatCss).toMatch(/\.dock-list-controls \.chat-project-filter select\s*{[^}]*width:\s*100%;/s)
  })
})
