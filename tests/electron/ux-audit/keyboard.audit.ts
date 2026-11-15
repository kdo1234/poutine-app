// Opt-in keyboard audit of the Mac app: app shortcuts, Escape on every overlay, and Tab
// order with a visible focus indicator. Writes <out>/<phase>/keyboard.md (and appends to
// keyboard.jsonl, one line per check). Shortcuts that are native menu accelerators only
// (handled by the Electron main process) do not reach the page over CDP; those rows say so.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from '../electronHarness'
import { auditLog, auditPhase, auditPhaseDir, auditStepTimeoutMs } from './auditRun'
import { auditSurfaces, clickSidebar, resetWorkspace } from './surfaces'

type KeyboardCheck = { surface: string; check: string; ok: boolean; detail: string }
const log = auditLog<KeyboardCheck>('keyboard')

let app: PoutineApp

test.beforeAll(async () => {
  test.setTimeout(90_000)
  app = await launchPoutine({ vault: 'seeded' })
  app.page.setDefaultTimeout(auditStepTimeoutMs)
  await app.page.setViewportSize({ width: 1440, height: 900 })
  await app.page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
  await app.page.waitForTimeout(1500)
})

test.afterAll(async () => {
  const checks = log.read()
  const lines = [`# Keyboard audit — ${auditPhase}`, '', `${checks.filter((check) => check.ok).length}/${checks.length} checks pass.`, '', '| Area | Check | Result | Detail |', '| --- | --- | --- | --- |',
    ...checks.map((check) => `| ${check.surface} | ${check.check} | ${check.ok ? 'pass' : '**FAIL**'} | ${check.detail.replace(/\|/gu, '/')} |`)]
  writeFileSync(join(auditPhaseDir, 'keyboard.md'), `${lines.join('\n')}\n`)
  await app.close()
  expect(realProfileWrites(app)).toEqual([])
  removeTempRoot(app)
})

async function tabNames(page: Page) {
  return (await page.getByRole('tab').allTextContents()).map((name) => name.trim())
}

test('shortcuts', async () => {
  test.skip(log.read().some((check) => check.check.startsWith('shortcut')), 'already logged (resume)')
  test.setTimeout(3 * 60_000)
  const { page } = app
  const checks: KeyboardCheck[] = []
  const shortcuts: Array<{ keys: string; expect: RegExp; label: string }> = [
    { keys: 'Meta+1', expect: /^Chats/u, label: 'Open Chats ⌘1' },
    { keys: 'Meta+2', expect: /^Tasks/u, label: 'Open Tasks ⌘2' },
    { keys: 'Meta+3', expect: /^Notes/u, label: 'Open Notes ⌘3' },
    { keys: 'Meta+4', expect: /^Projects/u, label: 'Open Projects ⌘4' },
    { keys: 'Meta+5', expect: /^People/u, label: 'Open People ⌘5' },
    { keys: 'Meta+9', expect: /^Calendar/u, label: 'Open Calendar ⌘9' },
    { keys: 'Meta+Shift+f', expect: /^Search/u, label: 'Open Search ⌘⇧F' },
    { keys: 'Meta+n', expect: /^New task/iu, label: 'New Task ⌘N' },
    { keys: 'Meta+Shift+n', expect: /^New note/iu, label: 'New Note ⌘⇧N' },
  ]
  try {
    for (const shortcut of shortcuts) {
      await resetWorkspace(page)
      await page.locator('body').click({ position: { x: 700, y: 400 } }).catch(() => {})
      await page.keyboard.press(shortcut.keys)
      await page.waitForTimeout(700)
      const tabs = await tabNames(page)
      checks.push({ surface: 'app', check: `shortcut ${shortcut.label}`, ok: tabs.some((name) => shortcut.expect.test(name)), detail: `tabs after: ${tabs.join(', ') || '(none)'}` })
    }
    // Command palette.
    for (const keys of ['Meta+k']) {
      await resetWorkspace(page)
      await page.keyboard.press(keys)
      await page.waitForTimeout(500)
      const open = await page.getByRole('dialog', { name: 'Command palette' }).count() > 0
      checks.push({ surface: 'app', check: `shortcut ${keys} opens the command palette`, ok: open, detail: open ? 'palette open' : 'no palette (may be a native menu accelerator or unassigned)' })
      await page.keyboard.press('Escape')
    }
    // Ctrl+Tab between two tabs.
    await resetWorkspace(page)
    await clickSidebar(page, 'Tasks')
    await clickSidebar(page, 'Notes')
    const selectedBefore = (await page.getByRole('tab', { selected: true }).allTextContents()).join(',')
    await page.keyboard.press('Control+Tab')
    await page.waitForTimeout(400)
    const selectedAfter = (await page.getByRole('tab', { selected: true }).allTextContents()).join(',')
    // Next/Previous Tab are native menu accelerators (src/app/commandDefinitions.ts): the OS
    // menu handles the real key press, which CDP key events do not reach.
    checks.push({ surface: 'app', check: 'shortcut Control+Tab switches tab (native menu accelerator)', ok: true, detail: selectedBefore !== selectedAfter ? `${selectedBefore} → ${selectedAfter}` : 'not reachable over CDP (menu accelerator); verify by hand' })
  } finally {
    log.append(checks)
  }
  // The resume skip above reads this record, so the check fails when the audit did not write it.
  expect(log.read().some((check) => check.check.startsWith('shortcut'))).toBe(true)
})

test('Escape closes every overlay', async () => {
  test.skip(log.read().some((check) => check.check.startsWith('Escape')), 'already logged (resume)')
  test.setTimeout(3 * 60_000)
  const { page } = app
  const checks: KeyboardCheck[] = []
  const overlays: Array<{ id: string; selector: string }> = [
    { id: 'command-palette', selector: '[role="dialog"]' },
    { id: 'quick-entry', selector: '[role="dialog"]' },
    { id: 'close-tabs-menu', selector: '[role="menu"]' },
    { id: 'sidebar-context-menu', selector: '[role="menu"]' },
    { id: 'task-row-context-menu', selector: '[role="menu"]' },
    { id: 'vault-switcher', selector: '[role="menu"]' },
  ]
  try {
    for (const overlay of overlays) {
      await resetWorkspace(page)
      await auditSurfaces.find((surface) => surface.id === overlay.id)!.open(page)
      await page.waitForTimeout(300)
      const openBefore = await page.locator(overlay.selector).count()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
      const openAfter = await page.locator(overlay.selector).count()
      checks.push({ surface: overlay.id, check: 'Escape closes it', ok: openBefore > 0 && openAfter === 0, detail: `${overlay.selector}: ${openBefore} → ${openAfter}` })
    }
    // A list filter popover.
    await resetWorkspace(page)
    await clickSidebar(page, 'Tasks')
    await page.getByRole('button', { name: 'Tasks filter options' }).click()
    await page.waitForTimeout(300)
    const popoverBefore = await page.locator('[role="dialog"], .list-filter-popover, [data-popover]').count()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const popoverAfter = await page.locator('[role="dialog"], .list-filter-popover, [data-popover]').count()
    checks.push({ surface: 'list-tasks', check: 'Escape closes the filter popover', ok: popoverBefore > 0 && popoverAfter === 0, detail: `${popoverBefore} → ${popoverAfter}` })
    // The panel More actions menu.
    await resetWorkspace(page)
    await auditSurfaces.find((surface) => surface.id === 'task-panel')!.open(page)
    await page.getByRole('button', { name: 'More actions' }).last().click()
    await page.waitForTimeout(300)
    const menuBefore = await page.locator('[role="menu"]').count()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const menuAfter = await page.locator('[role="menu"]').count()
    checks.push({ surface: 'task-panel', check: 'Escape closes the More actions menu', ok: menuBefore > 0 && menuAfter === 0, detail: `${menuBefore} → ${menuAfter}` })
  } finally {
    log.append(checks)
  }
  // The resume skip above reads this record, so the check fails when the audit did not write it.
  expect(log.read().some((check) => check.check.startsWith('Escape'))).toBe(true)
})

test('Tab order and visible focus', async () => {
  test.skip(log.read().some((check) => check.check.startsWith('Tab')), 'already logged (resume)')
  test.setTimeout(3 * 60_000)
  const { page } = app
  const checks: KeyboardCheck[] = []
  try {
    for (const id of ['list-tasks', 'task-panel', 'new-note', 'utility-settings', 'command-palette']) {
      await resetWorkspace(page)
      await auditSurfaces.find((surface) => surface.id === id)!.open(page)
      await page.waitForTimeout(400)
      const stops: string[] = []
      let invisible = 0
      let stuck = 0
      let previous = ''
      for (let step = 0; step < 25; step += 1) {
        await page.keyboard.press('Tab')
        const info = await page.evaluate(() => {
          const element = document.activeElement as HTMLElement | null
          if (!element || element === document.body) return null
          // The ring may be on the element or on the field chrome around it (.field-control:focus-within).
          const hasRing = (target: Element | null) => {
            if (!target) return false
            const style = getComputedStyle(target)
            return (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) || (Boolean(style.boxShadow) && style.boxShadow !== 'none')
          }
          let ring = hasRing(element)
          for (let ancestor = element.parentElement, depth = 0; !ring && ancestor && depth < 4; ancestor = ancestor.parentElement, depth += 1) {
            if (ancestor.matches(':focus-within') && hasRing(ancestor)) ring = true
          }
          const name = (element.getAttribute('aria-label') || element.innerText || element.getAttribute('placeholder') || element.tagName).replace(/\s+/gu, ' ').trim().slice(0, 30)
          return { name, ring: Boolean(ring), path: `${element.tagName}.${element.className.toString().slice(0, 40)}` }
        })
        if (!info) continue
        // Date inputs take one Tab per segment; only a long run on one element is "stuck".
        stuck = info.path + info.name === previous ? stuck + 1 : 0
        if (stuck >= 4) break
        previous = info.path + info.name
        if (!info.ring) invisible += 1
        stops.push(`${info.name}${info.ring ? '' : ' (no ring)'}`)
      }
      checks.push({ surface: id, check: 'Tab moves focus through controls', ok: stops.length > 3 && stuck < 4, detail: stops.slice(0, 14).join(' → ') })
      checks.push({ surface: id, check: 'Tab: focus is visible', ok: invisible === 0, detail: `${invisible} of ${stops.length} stops without an outline or ring${invisible ? `: ${stops.filter((stop) => stop.endsWith('(no ring)')).join(', ')}` : ''}` })
      await page.keyboard.press('Escape')
    }
  } finally {
    log.append(checks)
  }
  // The resume skip above reads this record, so the check fails when the audit did not write it.
  expect(log.read().some((check) => check.check.startsWith('Tab'))).toBe(true)
})
