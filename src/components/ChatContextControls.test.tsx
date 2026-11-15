import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCssWithImports } from '../styles/testCssImports'

describe('Chat context controls styles', () => {
  it('uses button foreground tokens for the mode chooser and icon', () => {
    const messagesCss = readCssWithImports(resolve(__dirname, '../styles/messages.css'))
    const fieldControlsCss = readCssWithImports(resolve(__dirname, '../styles/field-controls.css'))

    expect(messagesCss).toMatch(/\.composer \.chat-context-bar > div > svg\s*{[^}]*color:\s*var\(--button-icon\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar > div\s*{[^}]*align-items:\s*center;[^}]*justify-items:\s*center;[^}]*line-height:\s*var\(--type-line-single\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar > div\s*{[^}]*height:\s*var\(--composer-button-size,\s*var\(--button-inline-size\)\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar select\s*{[^}]*color:\s*var\(--button-text\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar select\s*{[^}]*line-height:\s*var\(--type-line-single\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar > div:has\(\.model-pill\)\s*{[^}]*height:\s*var\(--composer-button-size,\s*var\(--button-inline-size\)\);/s)
    expect(messagesCss).toMatch(/\.composer \.chat-context-bar \.model-pill\s*{[^}]*flex-wrap:\s*nowrap;/s)
    expect(messagesCss).toMatch(/\.model-pill-dot\s*{[^}]*margin:\s*0;[^}]*background-color:\s*color-mix\(in srgb, var\(--success\) 62%, var\(--success-bg\)\);/s)
    expect(fieldControlsCss).toMatch(/\.app-shell \.composer \.chat-context-bar select:not\(:disabled\):not\(\[readonly\]\)\s*{[^}]*color:\s*var\(--button-text\);/s)
  })
})
