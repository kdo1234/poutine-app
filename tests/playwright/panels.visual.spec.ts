import { expect, test, type Locator, type Page } from '@playwright/test'
import { installExtensionHarness, installPoutineAppHarness } from './appHarness'
import { waitForMotionToSettle } from './mobileHarness'
import { at } from '../../src/test/at';

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

async function expectLocatorInsideViewport(locator: Locator, width: number) {
  const box = await locator.boundingBox()
  expect(box).toBeTruthy()
  expect(box!.x).toBeGreaterThanOrEqual(-1)
  expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1)
}

async function expectVisibleControlsInsideViewport(page: Page, width: number) {
  await expectLocatorInsideViewport(page.locator('main').first(), width)
}

async function openNewNoteEditor(page: Page, initialText: string) {
  await page.setViewportSize({ width: 820, height: 760 })
  await page.goto('/')
  await page.getByRole('button', { name: /^Notes$/i }).click()
  await page.getByRole('button', { name: /create note from sidebar/i }).click()

  const editor = page.getByRole('textbox', { name: /Note body/i }).last()
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.type(initialText)
  return editor
}

async function codeMirrorElementMetrics(editor: Locator, selector: string, options: {
  limit: number
  visibleTextOnly?: boolean
}) {
  return editor.evaluate((element, { selector, limit, visibleTextOnly }) => {
    const rect = (node: HTMLElement) => {
      const box = node.getBoundingClientRect()
      return {
        left: Math.round(box.left),
        top: Math.round(box.top),
        right: Math.round(box.right),
        bottom: Math.round(box.bottom),
        width: Math.round(box.width),
        height: Math.round(box.height),
      }
    }
    const textRect = (line: HTMLElement) => {
      const textNode = Array.from(line.childNodes).find((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())
      if (!textNode) return null
      const range = document.createRange()
      range.selectNodeContents(textNode)
      const box = range.getBoundingClientRect()
      range.detach()
      return {
        left: Math.round(box.left),
        top: Math.round(box.top),
        right: Math.round(box.right),
        bottom: Math.round(box.bottom),
        width: Math.round(box.width),
        height: Math.round(box.height),
      }
    }

    return Array.from(element.querySelectorAll<HTMLElement>(selector))
      .filter((line) => !visibleTextOnly || Boolean(line.textContent?.trim() && line.getBoundingClientRect().height > 0))
      .slice(0, limit)
      .map((line, index) => ({
        index,
        text: line.textContent ?? '',
        ...rect(line),
        textRect: textRect(line),
      }))
  }, { selector, limit: options.limit, visibleTextOnly: options.visibleTextOnly === true })
}

async function codeMirrorLineTextOffsets(editor: Locator, limit: number) {
  const lines = await codeMirrorElementMetrics(editor, '.cm-line', { limit })
  return lines.map((line) => ({
    index: line.index,
    text: line.text,
    width: line.width,
    height: line.height,
    textOffset: line.textRect ? {
      left: line.textRect.left - line.left,
      top: line.textRect.top - line.top,
      width: line.textRect.width,
      height: line.textRect.height,
    } : null,
  }))
}

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
})

test('seeded list panels render without overflow across viewport widths', async ({ page }) => {
  await page.goto('/')
  const nav = page.getByRole('navigation')
  for (const width of [760, 1024, 1360]) {
    await page.setViewportSize({ width, height: 780 })
    for (const name of ['Chats', 'Tasks', 'Notes', 'Projects', 'People', 'Transcripts', 'Papers', 'Calendar', 'Search'] as const) {
      await nav.getByRole('button', { name: new RegExp(`^${name}$`, 'i') }).click()
      await expect(page.getByRole('region', { name }).last()).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await expectVisibleControlsInsideViewport(page, width)
    }
  }
})

test('seeded object detail panels keep editors and tab tooltips usable', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 760 })
  await page.goto('/')

  const detailTargets = [
    { list: 'Tasks', create: /create task from sidebar/i },
    { list: 'Notes', create: /create note from sidebar/i },
    { list: 'Projects', create: /create project from sidebar/i },
    { list: 'People', create: /create person from sidebar/i },
    { list: 'Transcripts', create: /create transcript from sidebar/i },
    { list: 'Papers', create: /create paper from sidebar/i },
  ]

  for (const target of detailTargets) {
    await page.getByRole('button', { name: new RegExp(`^${target.list}$`, 'i') }).click()
    await page.getByRole('button', { name: target.create }).click()
    await expect(page.getByRole('region').last()).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectVisibleControlsInsideViewport(page, 820)
  }

  await page.addStyleTag({
    content:
      '.workspace-tab [role="tab"] span { display: inline-block !important; max-width: 12px !important; overflow: hidden !important; text-overflow: ellipsis !important; white-space: nowrap !important; }',
  })
  const tab = page.getByRole('tab', { name: /^Tasks$/i }).first()
  await tab.hover()
  // The tooltip is set once the app has measured the label, which can be after the hover returns.
  await expect(tab).toHaveAttribute('data-tooltip', /\S/)
})

test('multi-object reference input uses bounded natural width and a borderless add icon', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 760 })
  await page.goto('/')

  await page.getByRole('button', { name: /^Tasks$/i }).click()
  await page.getByText('Review seeded Playwright task').click()

  const control = page.locator('.object-reference-set-input').first()
  await expect(control).toBeVisible()

  const metrics = await control.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const addButton = element.querySelector('.object-reference-set-add-button')
    const addButtonStyle = addButton ? getComputedStyle(addButton) : null
    const hiddenInput = element.querySelector('input')
    const hiddenInputStyle = hiddenInput ? getComputedStyle(hiddenInput) : null
    const chips = Array.from(element.querySelectorAll('.object-reference-chip')).map((chip) => chip.getBoundingClientRect())
    const addButtonRect = addButton?.getBoundingClientRect()
    const visibleItems = Array.from(element.querySelectorAll('.object-reference-set-icon, .object-reference-chip, .object-reference-set-add-button'))
      .map((node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
    const visibleRight = Math.max(...visibleItems.map((box) => box.right))
    const addButtonCenterY = addButtonRect ? addButtonRect.y + addButtonRect.height / 2 : 0
    return {
      width: rect.width,
      height: rect.height,
      right: rect.right,
      viewportWidth: window.innerWidth,
      fieldWidth: element.closest('.object-reference-field')?.getBoundingClientRect().width ?? 0,
      iconCount: element.querySelectorAll('.object-reference-set-icon').length,
      chipIconCount: element.querySelectorAll('.object-reference-chip .object-reference-display svg').length,
      chipCount: chips.length,
      firstChipY: chips[0]?.y ?? 0,
      chipYs: chips.map((chip) => chip.y),
      chipCenterYs: chips.map((chip) => chip.y + chip.height / 2),
      addButtonY: addButtonRect?.y ?? 0,
      addButtonCenterY,
      addButtonRowItemCount: visibleItems.filter((box) => Math.abs((box.y + box.height / 2) - addButtonCenterY) < 3).length,
      trailingSpace: rect.right - visibleRight,
      addButtonClass: addButton?.className ?? '',
      addButtonBorderColor: addButtonStyle?.borderTopColor ?? '',
      addButtonBackgroundColor: addButtonStyle?.backgroundColor ?? '',
      addButtonSvgCount: addButton?.querySelectorAll('svg').length ?? 0,
      addButtonText: addButton?.textContent?.trim() ?? '',
      hiddenInputWidth: hiddenInput?.getBoundingClientRect().width ?? -1,
      hiddenInputPointerEvents: hiddenInputStyle?.pointerEvents ?? '',
      clippedChipLabels: Array.from(element.querySelectorAll('.object-reference-chip .object-reference-display span'))
        .filter((label) => label.scrollWidth > label.clientWidth + 1)
        .map((label) => label.textContent?.trim() ?? ''),
    }
  })
  expect(metrics.width).toBeGreaterThanOrEqual(180)
  expect(metrics.width).toBeLessThan(520)
  expect(metrics.right).toBeLessThanOrEqual(metrics.viewportWidth + 1)
  expect(Math.abs(metrics.fieldWidth - metrics.width)).toBeLessThan(4)
  expect(metrics.height).toBeLessThan(90)
  expect(metrics.chipCount).toBeGreaterThanOrEqual(3)
  expect(metrics.chipCenterYs.some((chipY) => Math.abs(chipY - metrics.addButtonCenterY) < 3)).toBe(true)
  expect(metrics.addButtonRowItemCount).toBeGreaterThan(1)
  if (metrics.chipCenterYs.every((chipY) => Math.abs(chipY - metrics.addButtonCenterY) < 3)) {
    expect(metrics.trailingSpace).toBeLessThan(16)
  }
  expect(metrics.clippedChipLabels).toEqual([])
  expect(metrics.iconCount).toBe(1)
  expect(metrics.chipIconCount).toBe(0)
  expect(metrics.addButtonClass).toContain('button-borderless')
  expect(metrics.addButtonBorderColor).toBe('rgba(0, 0, 0, 0)')
  expect(metrics.addButtonBackgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(metrics.addButtonSvgCount).toBe(1)
  expect(metrics.addButtonText).toBe('')
  expect(metrics.hiddenInputWidth).toBe(0)
  expect(metrics.hiddenInputPointerEvents).toBe('none')

  await page.getByRole('button', { name: 'Remove Susie Playwright' }).click()
  await page.getByRole('button', { name: 'Remove Morgan Harness' }).click()
  await expect(page.locator('.object-reference-chip')).toHaveCount(1)
  const oneChipMetrics = await control.evaluate((element) => {
    const chip = element.querySelector('.object-reference-chip')?.getBoundingClientRect()
    const addButton = element.querySelector('.object-reference-set-add-button')?.getBoundingClientRect()
    return {
      chipCenterY: chip ? chip.y + chip.height / 2 : 0,
      addButtonCenterY: addButton ? addButton.y + addButton.height / 2 : 0,
    }
  })
  expect(Math.abs(oneChipMetrics.chipCenterY - oneChipMetrics.addButtonCenterY)).toBeLessThan(3)

  const emptyPoint = await control.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const occupied = Array.from(element.querySelectorAll('.object-reference-set-icon, .object-reference-chip, .object-reference-set-add-button'))
      .map((node) => node.getBoundingClientRect())
    for (let y = rect.top + 6; y < rect.bottom - 6; y += 6) {
      for (let x = rect.left + 6; x < rect.right - 6; x += 6) {
        const hitsOccupied = occupied.some((box) => x >= box.left - 2 && x <= box.right + 2 && y >= box.top - 2 && y <= box.bottom + 2)
        if (!hitsOccupied) return { x, y }
      }
    }
    return null
  })
  expect(emptyPoint).toBeTruthy()
  await page.mouse.click(emptyPoint!.x, emptyPoint!.y)
  await expect(page.locator('.reference-picker')).toHaveCount(0)

  await control.locator('.object-reference-set-add-button').click()
  const referencePicker = page.locator('.reference-picker').first()
  await expect(referencePicker).toBeVisible()
  await expectLocatorInsideViewport(referencePicker, 820)
  const clampedPickerMetrics = await referencePicker.evaluate((picker) => {
    const pickerBox = picker.getBoundingClientRect()
    const anchorBox = document.querySelector('.object-reference-set-add-button')?.getBoundingClientRect()
    return {
      left: pickerBox.left,
      width: pickerBox.width,
      anchorLeft: anchorBox?.left ?? 0,
      expectedLeft: Math.max(8, Math.min(anchorBox?.left ?? 0, window.innerWidth - pickerBox.width - 8)),
    }
  })
  expect(Math.abs(clampedPickerMetrics.left - clampedPickerMetrics.expectedLeft)).toBeLessThan(3)

  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Projects$/i }).click()
  // The row's title, not its middle: with wider fonts a person chip sits there and opens the person.
  await page.getByRole('treeitem', { name: /^Playwright Project\b/ }).getByText('Playwright Project', { exact: true }).first().click()
  const projectPanel = page.locator('.workspace-tab-panel', { hasText: 'Seeded project for browser layout tests.' })
  const projectControl = projectPanel.locator('.object-reference-set-input').first()
  await expect(projectControl).toBeVisible()
  const projectMetrics = await projectControl.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const chip = element.querySelector('.object-reference-chip')?.getBoundingClientRect()
    const styles = getComputedStyle(element)
    return {
      height: rect.height,
      chipHeight: chip?.height ?? 0,
      minHeight: styles.minHeight,
      chipCount: element.querySelectorAll('.object-reference-chip').length,
      clippedChipLabels: Array.from(element.querySelectorAll('.object-reference-chip .object-reference-display span'))
        .filter((label) => label.scrollWidth > label.clientWidth + 1)
        .map((label) => label.textContent?.trim() ?? ''),
    }
  })

  expect(projectMetrics.chipCount).toBe(1)
  expect(projectMetrics.height).toBeLessThanOrEqual(30)
  expect(projectMetrics.chipHeight).toBeLessThanOrEqual(22)
  expect(projectMetrics.minHeight).toBe('28px')
  expect(projectMetrics.clippedChipLabels).toEqual([])
})

test('markdown toolbar separates editing buttons from source controls across panel widths', async ({ page }) => {
  await page.goto('/')

  for (const width of [640, 820, 1180]) {
    await page.setViewportSize({ width, height: 760 })
    await page.getByRole('button', { name: /^Notes$/i }).click()
    await page.getByRole('button', { name: /create note from sidebar/i }).click()

    const panel = page.getByRole('region').last()
    const toolbar = panel.locator('.mdxeditor-toolbar').first()
    const editingToolbar = panel.locator('.markdown-toolbar').first()
    const editingButtonStrip = panel.locator('.markdown-toolbar-primary').first()
    const sourceToggleWrapper = panel.locator('.markdown-toolbar-pinned').first()

    await expect(toolbar).toBeVisible()
    await expect(editingToolbar).toBeVisible()
    await expect(sourceToggleWrapper).toBeVisible()

    const toolbarBox = await toolbar.boundingBox()
    const editingBox = await editingToolbar.boundingBox()
    const sourceBox = await sourceToggleWrapper.boundingBox()
    expect(toolbarBox).toBeTruthy()
    expect(editingBox).toBeTruthy()
    expect(sourceBox).toBeTruthy()

    expect(editingBox!.x + editingBox!.width).toBeLessThanOrEqual(sourceBox!.x + 1)
    expect(sourceBox!.x + sourceBox!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width + 1)

    const stripMetrics = await editingButtonStrip.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }))
    expect(stripMetrics.clientWidth).toBeGreaterThan(0)
    expect(stripMetrics.scrollWidth).toBeGreaterThanOrEqual(stripMetrics.clientWidth)

    await expectNoHorizontalOverflow(page)
  }
})

test('markdown code toolbar toggles selected text without renderer crash', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await openNewNoteEditor(page, 'const answer = 42')
  await page.keyboard.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Format' }).click()
  await page.getByRole('menuitem', { name: 'Code' }).click()

  await expect(page.locator('.app-shell')).toBeVisible()
  await expect(page.locator('.markdown-body-editor')).toContainText('const answer = 42')
  expect(pageErrors.filter((message) => message.includes('selection has been lost'))).toEqual([])
})

test('markdown source line numbers are aligned on initial load', async ({ page }) => {
  await openNewNoteEditor(page, "asdasdasd'asdasdasd\n\nsdasdsa\n\nd\n\nsadas\n\nd\n\nasd\n\nasd\n\nsa\n\ndsdsadasd\n\n![](https://www.datarobot.com/wp-content/uploads/2025/08/financebench-hyde-retrieval-generative-model-1536x1424.png)asasdsad")

  await page.getByRole('button', { name: 'Markdown source' }).last().click()

  const sourceEditor = page.locator('.markdown-body-mdxeditor .cm-editor').last()
  await expect(sourceEditor).toBeVisible()

  const sourceMetrics = async () => {
    const gutterRows = await codeMirrorElementMetrics(sourceEditor, '.cm-lineNumbers .cm-gutterElement', { limit: 20, visibleTextOnly: true })
    const lines = await codeMirrorElementMetrics(sourceEditor, '.cm-line', { limit: gutterRows.length })
    return { gutterRows, lines }
  }

  const beforeInteraction = await sourceMetrics()
  const uniqueInitialRights = new Set(beforeInteraction.gutterRows.map((line) => line.right))
  const uniqueInitialWidths = new Set(beforeInteraction.gutterRows.map((line) => line.width))
  const uniqueInitialTextRights = new Set(beforeInteraction.gutterRows.map((line) => line.textRect?.right))
  expect(uniqueInitialRights.size).toBe(1)
  expect(uniqueInitialWidths.size).toBe(1)
  expect(uniqueInitialTextRights.size).toBe(1)
  for (let index = 0; index < beforeInteraction.gutterRows.length; index += 1) {
    const gutterLine = at(beforeInteraction.gutterRows, index)
    const contentLine = at(beforeInteraction.lines, index)
    expect(gutterLine.textRect?.right).toBe(gutterLine.right - 10)
    expect(gutterLine.top).toBe(contentLine.top)
    expect(gutterLine.height).toBe(contentLine.height)
    if (contentLine.textRect) {
      expect(gutterLine.textRect?.top).toBe(contentLine.textRect.top)
    }
  }

  await page.waitForTimeout(300)
  expect(await sourceMetrics()).toEqual(beforeInteraction)

  await sourceEditor.locator('.cm-line').nth(2).click()

  const afterInteraction = await sourceMetrics()
  expect(afterInteraction).toEqual(beforeInteraction)
})

test('code text editor line numbers keep the text column aligned on initial load', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 760 })
  await page.goto('/')
  await page.getByRole('button', { name: /switch to advanced mode/i }).click()
  await page.getByRole('button', { name: /^Settings$/i }).click()
  await page.getByRole('button', { name: /^Edit Rules…$/ }).click()

  const rawEditor = page.locator('.code-text-editor .cm-editor').last()
  await expect(rawEditor).toBeVisible()
  // The popup scales in: measure only once its open motion has finished.
  await waitForMotionToSettle(page)

  const lineMetrics = () => codeMirrorLineTextOffsets(rawEditor, 8)

  const beforeInteraction = await lineMetrics()
  await rawEditor.click({ position: { x: 80, y: 24 } })
  const afterInteraction = await lineMetrics()

  expect(afterInteraction).toEqual(beforeInteraction)
  const firstTextLine = beforeInteraction.find((line) => line.textOffset)
  expect(firstTextLine).toBeTruthy()
})

test('advanced utility panels and popovers stay inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 760 })
  await page.goto('/')
  await page.getByRole('button', { name: /switch to advanced mode/i }).click()

  const utilityPanels = [
    { button: /^Jobs(?:\s*\(\d+\))?$/i, text: 'Jobs' },
    { button: /^Schema$/i, text: 'Schema' },
    { button: /^SQL$/i, text: 'SQL' },
    { button: /^Settings$/i, text: 'Settings' },
    { button: /^Guides$/i, text: 'User Guide' },
    // The page takes its device class from the browser's platform: only the Mac offers LAN pairing.
    { button: /^Sync$/i, text: process.platform === 'darwin' ? 'Pair a Device' : 'Conflict Inbox' },
    { button: /^Pairs$/i, text: 'Pairs TOML' },
    { button: /^Eval$/i, text: 'Eval' },
    { button: /^Compare$/i, text: 'Model Comparison TOML' },
    { button: /^Models$/i, text: 'Models' },
    { button: /^History$/i, text: 'History' },
  ] as const

  for (const { button, text } of utilityPanels) {
    await page.getByRole('button', { name: button }).click()
    await expect(page.locator('main')).toContainText(text)
    await expectNoHorizontalOverflow(page)
    await expectVisibleControlsInsideViewport(page, 900)
  }

  await page.getByRole('tab').first().click({ button: 'right' })
  const menu = page.getByRole('menu').first()
  await expect(menu).toBeVisible()
  await expectLocatorInsideViewport(menu, 900)
})

test('browser extension popup and options layouts show recoverable states', async ({ page }) => {
  await installExtensionHarness(page)
  for (const width of [420, 640]) {
    await page.setViewportSize({ width, height: 720 })
    await page.goto('/browser-extension/poutine-clipper/popup.html')
    await expect(page.getByRole('button', { name: /save/i })).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await expectVisibleControlsInsideViewport(page, width)

    await page.goto('/browser-extension/poutine-clipper/options.html')
    await page.getByLabel(/port/i).fill('70000')
    await page.getByRole('button', { name: /save/i }).click()
    await expect(page.locator('#status')).toContainText('Saved')
    await expectNoHorizontalOverflow(page)
  }
})
