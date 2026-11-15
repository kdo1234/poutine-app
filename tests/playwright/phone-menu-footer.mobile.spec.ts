import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp } from './mobileHarness'

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the slide-out menu is the iPhone drawer')
  await installMobileNativeHarness(page, { deviceKind: 'iphone' })
  await openMobileApp(page)
})

/**
 * The slide-out menu's rows scroll above its footer (build label, sync status, model): the footer never covers a row, so a
 * tap on any row, Settings included, lands on that row. The XCUITest accessibility tree reports rows scrolled out of view as
 * hittable (BackupReminder/Settings UI tests), so the guard is geometric: the scroller ends where the footer starts, and every
 * row, once scrolled into view, is the element under its own centre point.
 */
for (const [name, size] of [['portrait', { width: 402, height: 874 }], ['landscape', { width: 874, height: 402 }]] as const) {
  test(`the phone menu footer never covers a row (${name})`, async ({ page }) => {
    await page.setViewportSize(size)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
    // The drawer slides in: measure once it rests at the screen's left edge.
    await page.waitForFunction(() => Math.abs(document.querySelector('.phone-slide-menu')?.getBoundingClientRect().left ?? -1) < 0.5)
    const result = await page.evaluate(async () => {
      const scroller = document.querySelector<HTMLElement>('.phone-slide-menu-items')
      const footer = document.querySelector<HTMLElement>('.phone-slide-menu-footer')
      if (!scroller || !footer) return { missing: true as const }
      const rows = [...scroller.querySelectorAll<HTMLElement>('button, [role="switch"]')]
      const covered: string[] = []
      for (const row of rows) {
        row.scrollIntoView({ block: 'nearest' })
        await new Promise((resolve) => requestAnimationFrame(() => { resolve(null) }))
        const box = row.getBoundingClientRect()
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        if (!top || !(row === top || row.contains(top))) covered.push(row.getAttribute('aria-label') ?? row.textContent?.trim().slice(0, 24) ?? '?')
      }
      scroller.scrollTop = scroller.scrollHeight
      const last = rows[rows.length - 1]?.getBoundingClientRect()
      return {
        missing: false as const,
        covered,
        rowCount: rows.length,
        scrollerBottom: scroller.getBoundingClientRect().bottom,
        footerTop: footer.getBoundingClientRect().top,
        lastBottom: last?.bottom ?? 0,
      }
    })
    expect(result.missing).toBe(false)
    if (result.missing) return
    expect(result.rowCount).toBeGreaterThan(10)
    expect(result.covered, 'rows whose centre is covered by another element').toEqual([])
    expect(result.scrollerBottom).toBeLessThanOrEqual(result.footerTop + 0.5)
    expect(result.lastBottom).toBeLessThanOrEqual(result.footerTop + 0.5)
  })
}
