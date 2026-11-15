// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

const stylesDir = __dirname
const popupsCss = readFileSync(resolve(stylesDir, 'popups.css'), 'utf8')

function cssFile(name: string) {
  return readFileSync(resolve(stylesDir, name), 'utf8')
}

describe('popup style contract', () => {
  it('defines the shared centered popup shell', () => {
    for (const selector of [
      '.popup-backdrop',
      '.popup-frame',
      '.popup-frame-sm',
      '.popup-frame-md',
      '.popup-frame-lg',
      '.popup-header',
      '.popup-body',
      '.popup-actions',
    ]) {
      expect(popupsCss).toContain(selector)
    }
    expect(popupsCss).toMatch(/\.popup-backdrop\s*{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*z-index:\s*var\(--z-modal\);/s)
    expect(popupsCss).toMatch(/\.popup-frame\s*{[^}]*border:[^;]*var\(--border\);[^}]*border-radius:\s*var\(--popup-radius\);[^}]*background:\s*var\(--panel\);[^}]*box-shadow:\s*var\(--popup-shadow\);/s)
  })

  it('keeps the lock screen above modals and hover tooltips', () => {
    const theme = cssFile('theme.css')
    const lock = cssFile('app-lock.css')
    const panels = cssFile('panels.css')
    const root = /:root\s*\{([^}]*)\}/s.exec(theme)?.[1] ?? ''
    const lockZ = Number(/--z-lock:\s*(\d+)/.exec(root)?.[1])
    const modalZ = Number(/--z-modal:\s*(\d+)/.exec(theme)?.[1])
    const tooltipZ = Number(/\.app-hover-tooltip\s*\{[^}]*z-index:\s*(\d+)/s.exec(panels)?.[1])
    expect(lockZ).toBeGreaterThan(modalZ)
    expect(lockZ).toBeGreaterThan(tooltipZ)
    expect(lock).toMatch(/\.app-lock-screen\s*{[^}]*z-index:\s*var\(--z-lock\);/s)
    expect(lock).not.toMatch(/z-index:\s*\d+/)
  })

  it('removes migrated centered modal shell selectors from feature CSS', () => {
    expect(cssFile('sync.css')).not.toContain('.sync-pair-modal-backdrop')
    expect(cssFile('sync.css')).not.toContain('.sync-pair-modal {')
    expect(cssFile('command-palette.css')).not.toContain('.quick-entry-backdrop')
    expect(cssFile('command-palette.css')).not.toContain('.command-palette-backdrop')
    expect(cssFile('sidebar.css')).not.toContain('.browser-extension-notice-backdrop')
  })

  it('keeps feature CSS from redefining migrated centered modal shell visuals', () => {
    const failures: string[] = []
    for (const file of ['sync.css', 'command-palette.css', 'sidebar.css', 'sidebar-settings.css']) {
      const source = cssFile(file).replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = at(match, 1).trim().replace(/\s+/g, ' ')
        const body = at(match, 2)
        if (!/(\.sync-pair-popup\b|\.sync-conflict-modal\b|\.quick-entry-dialog\b|\.command-palette\b|\.browser-extension-notice\b|\.git-repo-backup-dialog\b)/.test(selector)) continue
        if (selector.includes('.command-palette input')) continue
        if (selector.includes('.command-palette-item kbd')) continue
        if (/(position:\s*fixed|inset:\s*0|box-shadow:|border-radius:\s*(?!var\(--field-radius\))|background:\s*var\(--panel\)|border:\s*1px solid var\(--border\))/.test(body)) {
          const line = source.slice(0, match.index).split('\n').length
          failures.push(`${file}:${line}: ${selector}`)
        }
      }
    }
    expect(failures).toEqual([])
  })
})
