// @vitest-environment node
import { readFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

const stylesDir = resolve(__dirname)

const legacyManifests: Record<string, string[]> = {
  'mobile.css': [
    './mobile-layout.css',
    './phone-navigation.css',
    './phone-actions.css',
    './density-tokens.css',
    './mobile-panel-overrides.css',
    './mobile-keyboard.css',
    './mobile-mlx.css',
    './mobile-error-tray.css',
  ],
  'field-controls.css': [
    './field-checkbox-popover.css',
    './field-chrome.css',
    './reference-picker.css',
    './date-picker.css',
    './reference-array.css',
    './field-dictation.css',
    './notice-card.css',
  ],
  'misc-palette.css': [
    './object-panel-extras.css',
    './command-palette.css',
    './settings-panels.css',
    './sync.css',
    './settings-controls.css',
  ],
  'eval.css': [
    './utility-panel-shell.css',
    './eval-table-view.css',
    './eval-runner.css',
    './textarea-copy-overlay.css',
    './eval-log.css',
    './jobs-panel.css',
  ],
}

function readStyle(file: string) {
  return readFileSync(resolve(stylesDir, file), 'utf8')
}

function stripImportManifest(css: string) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^@import\s+['"][^'"]+['"];\s*$/gm, '')
    .trim()
}

function importPaths(css: string) {
  return Array.from(css.matchAll(/^@import\s+['"]([^'"]+)['"];\s*$/gm), (match) => match[1])
}

function cssRules(css: string) {
  return Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
    selector: at(match, 1).trim(),
    body: at(match, 2),
  }))
}

describe('CSS ownership boundaries', () => {
  it('keeps historical large CSS files as import-only manifests', () => {
    for (const [file, imports] of Object.entries(legacyManifests)) {
      const css = readStyle(file)
      expect(importPaths(css)).toEqual(imports)
      expect(stripImportManifest(css)).toBe('')
    }
  })

  it('keeps shared panel body layout classes behavior-named', () => {
    const allCss = readdirSync(stylesDir)
      .filter((file) => file.endsWith('.css'))
      .map(readStyle)
      .join('\n')
    const forbiddenPanelBodyNames = [
      'task',
      'note',
      'project',
      'person',
      'transcript',
      'paper',
      'source',
      'calendar',
      'date',
      'history',
      'settings',
      'sync',
      'eval',
      'jobs',
    ]

    for (const name of forbiddenPanelBodyNames) {
      expect(allCss).not.toContain(`.panel-body-${name}`)
    }
    expect(allCss).toContain('.panel-body-fit-content')
    expect(allCss).not.toContain('.panel-body-edge-to-edge')
    expect(allCss).not.toContain('.screen-scroll-edge')
    expect(allCss).not.toContain('.related-task-section')
  })

  it('keeps panel-specific selectors out of generic spacing and scroll rules', () => {
    const layoutProperties = /(?:^|[;\s])(?:display|grid|grid-template(?:-[\w-]+)?|gap|height|min-height|max-height|overflow(?:-[\w-]+)?|padding(?:-[\w-]+)?|margin(?:-[\w-]+)?|scroll-padding(?:-[\w-]+)?|scrollbar(?:-[\w-]+)?)\s*:/m
    const forbiddenLayoutSelectors = [
      '.task-detail',
      '.note-detail',
      '.project-detail',
      '.person-detail',
      '.transcript-detail',
      '.page-detail',
      '.document-detail',
      '.calendar-panel',
      '.date-detail',
      '.git-history-panel',
    ]

    for (const file of readdirSync(stylesDir).filter((entry) => entry.endsWith('.css'))) {
      for (const rule of cssRules(readStyle(file))) {
        if (!layoutProperties.test(rule.body)) continue
        for (const selector of forbiddenLayoutSelectors) {
          expect(rule.selector, `${file}: ${rule.selector}`).not.toContain(selector)
        }
      }
    }
  })
})

describe('error and help text wrapping (L10N-15, D9)', () => {
  it.each([
    ['field-chrome.css', '.field-error-message'],
    ['command-palette.css', '.settings-muted'],
    ['command-palette.css', '.settings-status-message'],
    ['notice-card.css', '.error-notice span'],
  ])('%s wraps %s anywhere so a long URL or path never overflows', (file, selector) => {
    const css = readFileSync(resolve(stylesDir, file), 'utf8')
    const blocks = [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)]
      .filter((match) => at(match, 1).replace(/\/\*[\s\S]*?\*\//gu, '').split(',').map((part) => part.trim()).includes(selector))
    expect(blocks.some((match) => /overflow-wrap:\s*anywhere;/u.test(at(match, 2)))).toBe(true)
  })
})
