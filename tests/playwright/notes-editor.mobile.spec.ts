import type { Locator, Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installMobileNativeHarness, openMobileApp, showNativeKeyboard, waitForMotionToSettle, waitForPanelContent } from './mobileHarness'

// N1: the iPhone/iPad note editor feels like Apple Notes — content first (the first
// line is the Title, no chip row, no inline Flashcards block), a floating formatting
// pill attached above the keyboard while typing and a bottom toolbar otherwise.
// Viewports are the owner's devices: iPhone 17 Pro Max and iPad Air 13-inch (M4).

const viewports = { iphone: { width: 440, height: 956 }, ipad: { width: 1024, height: 1366 } }
const keyboardHeight = 336

const tableNote = [
  '+++',
  'format = "poutine.note.v1"',
  'id = "note_n1_table"',
  'createdAt = 2026-09-06T09:00:00.000Z',
  'updatedAt = 2026-09-06T09:00:00.000Z',
  'pinned = false',
  'archived = false',
  'sequence = 0',
  'people = []',
  'sourceQuoteText = ""',
  '+++',
  '# Budget table',
  '',
  'Costs so far.',
  '',
  '| Item | Cost |',
  '| --- | --- |',
  '| Venue | 1200 |',
  '| Catering | 800 |',
  '',
  '## Details',
  '',
  'Deposit is due Friday.',
  '',
  'Second paragraph.',
  '',
  '## Later',
  '',
  'Follow up.',
  '',
].join('\n')

type HarnessWindow = Window & {
  __poutineMobileHarnessVault: Map<string, string>
  __n1SetVisualViewport?: (height: number, offsetTop: number) => void
}

test.beforeEach(async ({ page }, testInfo) => {
  const kind = testInfo.project.name === 'ipad' ? 'ipad' : 'iphone'
  await page.setViewportSize(viewports[kind])
  // A controllable visualViewport (WebKit's own never shrinks in Playwright): tests move
  // the keyboard edge with `__n1SetVisualViewport`, which fires the same resize event iOS does.
  await page.addInitScript(() => {
    const target = new EventTarget()
    // Follows the layout viewport until a test moves the keyboard edge.
    let height: number | null = null
    let offsetTop = 0
    // Getters (not Object.assign, which would copy their current values).
    const viewport = Object.defineProperties(target, {
      height: { get: () => height ?? window.innerHeight },
      width: { get: () => window.innerWidth },
      offsetTop: { get: () => offsetTop },
      offsetLeft: { get: () => 0 },
      pageTop: { get: () => offsetTop },
      pageLeft: { get: () => 0 },
      scale: { get: () => 1 },
    })
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => viewport })
    Object.assign(window, {
      __n1SetVisualViewport: (nextHeight: number, nextOffsetTop: number) => {
        height = nextHeight
        offsetTop = nextOffsetTop
        target.dispatchEvent(new Event('resize'))
      },
    })
  })
  await installMobileNativeHarness(page, { deviceKind: kind, seedDemoVault: true, files: { 'note/note_n1_table.md': tableNote } })
  await openMobileApp(page)
})

async function openNote(page: Page, title: string) {
  const deviceClass = await page.locator('.app-shell').getAttribute('data-device-class')
  if (deviceClass === 'iphone') {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarMenuTap', { detail: {} })))
    await page.locator('.phone-slide-menu.phone-slide-menu-open').waitFor()
    await page.locator('.phone-slide-menu button[aria-label="Notes"]').first().tap()
  } else {
    await page.locator('.sidebar button').filter({ hasText: /^Notes$/ }).filter({ visible: true }).first().tap()
  }
  await waitForPanelContent(page, 'list:notes')
  await page.locator('.workspace-tab-panel[data-panel-id="list:notes"]').getByText(title, { exact: true }).first().tap()
  const editor = page.locator('.markdown-body-editor[data-chrome="notes"]').filter({ visible: true })
  await editor.locator('.markdown-body-content[contenteditable]').waitFor()
  await waitForMotionToSettle(page)
  return editor
}

async function focusEditorAtEnd(page: Page) {
  await page.locator('.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable]').filter({ visible: true }).evaluate((element) => {
    const content = element as HTMLElement
    content.focus()
    const range = document.createRange()
    range.selectNodeContents(content.lastElementChild ?? content)
    range.collapse(false)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
}

test('the note starts at the top: first line is the Title, no chip row, no inline Flashcards', async ({ page }, testInfo) => {
  const editor = await openNote(page, 'Launch checklist')
  const panel = page.locator('.workspace-tab-panel').filter({ has: editor })
  await expect(panel.locator('.form-field-grid')).toHaveCount(0)
  await expect(panel.locator('.flashcard-extraction-section')).toHaveCount(0)
  // The iPhone has no top toolbar (the pill and bottom bar); the iPad has the Mac's.
  if (testInfo.project.name === 'iphone') await expect(editor.locator('.mdxeditor-toolbar')).toBeHidden()
  else await expect(editor.locator('.mdxeditor-toolbar')).toBeVisible()

  const firstLine = editor.locator('.markdown-body-content[contenteditable] > :first-child')
  await expect(firstLine).toHaveText('Launch checklist')
  const metrics = await firstLine.evaluate((element) => {
    const style = getComputedStyle(element)
    const body = element.parentElement!.querySelector('p')!
    return { top: element.getBoundingClientRect().top, size: parseFloat(style.fontSize), weight: Number(style.fontWeight), bodySize: parseFloat(getComputedStyle(body).fontSize), bodyLineHeight: parseFloat(getComputedStyle(body).lineHeight) }
  })
  if (testInfo.project.name === 'iphone') expect(metrics.top, 'first content line from the top (pt)').toBeLessThanOrEqual(110)
  expect(metrics.size).toBeGreaterThanOrEqual(26)
  expect(metrics.weight).toBeGreaterThanOrEqual(700)
  expect(metrics.bodySize).toBeGreaterThanOrEqual(16)
  expect(metrics.bodyLineHeight / metrics.bodySize).toBeGreaterThanOrEqual(1.35)

  // Project and people show as one compact line under the title; Details opens the sheet.
  const details = editor.locator('.note-summary-line')
  await expect(details).toContainText('Product launch')
  await expect(details).toContainText('Alex Example')
  const titleBox = await firstLine.boundingBox()
  const detailsBox = await details.boundingBox()
  expect(detailsBox!.y).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height - 1)
  await details.tap()
  const sheet = page.getByRole('dialog', { name: 'Note details' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('.project-breadcrumb-field')).toBeVisible()
})

test('iPad keeps the content in a readable column with Notes-like side margins', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'iPad readable width')
  const editor = await openNote(page, 'Launch checklist')
  const box = await editor.locator('.markdown-body-content[contenteditable]').boundingBox()
  expect(box!.width).toBeLessThanOrEqual(720)
})

const buttonLabels = (bar: Locator) => bar.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))

test('the iPhone bottom bar and keyboard pill use the Mac toolbar grouping and menus', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'iphone', 'the iPad has the top toolbar')
  await openNote(page, 'Launch checklist')
  const bottomBar = page.locator('.note-bottom-toolbar')
  await expect(bottomBar).toBeVisible()
  expect(await buttonLabels(bottomBar)).toEqual(['Markdown source', 'Contents', 'Checklist', 'Attach', 'Capture', 'New note'])

  await focusEditorAtEnd(page)
  const pill = page.locator('.note-keyboard-toolbar')
  const viewportHeight = await page.evaluate(() => window.innerHeight)
  await showNativeKeyboard(page, keyboardHeight)
  await expect(pill).toBeVisible()
  await expect(bottomBar).toBeHidden()
  await expect.poll(async () => {
    const box = await pill.boundingBox()
    return box ? Math.round(viewportHeight - keyboardHeight - (box.y + box.height)) : -1
  }, { message: 'gap between the pill and the keyboard' }).toBeGreaterThanOrEqual(0)
  const gap = await pill.boundingBox().then((box) => viewportHeight - keyboardHeight - (box!.y + box!.height))
  expect(gap).toBeLessThanOrEqual(16)
  const pillLabels = await buttonLabels(pill)
  expect(pillLabels.slice(0, 5)).toEqual(['Format', 'Heading', 'List', 'Insert', 'Undo'])
  expect(pillLabels.at(-1)).toBe('Hide keyboard')
  // Promote to task is on the pill only in a checklist item; the caret is in a paragraph.
  expect(pillLabels).not.toContain('Promote to task')

  // The visual viewport shrinking further (keyboard + suggestions bar) moves the pill with it.
  await page.evaluate((height) => (window as unknown as HarnessWindow).__n1SetVisualViewport!(height, 0), viewportHeight - 400)
  await expect.poll(async () => {
    const box = await pill.boundingBox()
    return box ? Math.round(viewportHeight - 400 - (box.y + box.height)) : -1
  }).toBeGreaterThanOrEqual(0)

  // Format opens the Mac's Format row above the pill, and the note keeps focus (the keyboard stays up).
  await pill.getByRole('button', { name: 'Format' }).tap()
  const format = page.getByRole('menu', { name: 'Format' })
  expect(await format.getByRole('menuitem').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))).toEqual(['Bold', 'Italic', 'Strikethrough', 'Quote', 'Code'])
  const [menuBox, pillBox] = await Promise.all([format.boundingBox(), pill.boundingBox()])
  expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(pillBox!.y + 1)
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.markdown-body-content')))).toBe(true)
  await format.getByRole('menuitem', { name: 'Bold' }).tap()
  await expect(format).toHaveCount(0)
  await expect(pill).toBeVisible()

  // Heading offers the Mac's levels plus a code block; Markdown-only, no underline or highlight.
  await pill.getByRole('button', { name: 'Heading' }).tap()
  const heading = page.getByRole('menu', { name: 'Heading level' })
  expect(await heading.getByRole('menuitem').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))).toEqual(['Normal text', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Code block'])
  await expect(page.getByRole('menuitem', { name: /underline|highlight/i })).toHaveCount(0)
})

test('the iPad note has the Mac top toolbar with touch-sized buttons, and no pill', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'ipad', 'the iPhone has the keyboard pill')
  const editor = await openNote(page, 'Launch checklist')
  const toolbar = editor.getByRole('toolbar', { name: 'Markdown formatting toolbar' })
  await expect(toolbar).toBeVisible()
  expect((await buttonLabels(toolbar)).slice(0, 6)).toEqual(['Format', 'Heading', 'List', 'Insert', 'Undo', 'Redo'])
  await expect(editor.getByRole('button', { name: 'Markdown source' })).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Contents' })).toBeVisible()
  const formatBox = await toolbar.getByRole('button', { name: 'Format' }).boundingBox()
  expect(formatBox!.height).toBeGreaterThanOrEqual(40)
  await expect(page.locator('.note-bottom-toolbar')).toHaveCount(0)
  await focusEditorAtEnd(page)
  await showNativeKeyboard(page, keyboardHeight)
  await expect(page.locator('.note-keyboard-toolbar')).toHaveCount(0)
  // The Insert menu offers Attach (photo library, camera, file) on touch.
  await toolbar.getByRole('button', { name: 'Insert' }).tap()
  await expect(page.getByRole('menu', { name: 'Insert' }).getByRole('menuitem', { name: 'Attach' })).toBeVisible()
})

test('Details and Extract flashcards live in the ••• menu; rich text and source switch on the toolbar', async ({ page }, testInfo) => {
  await openNote(page, 'Launch checklist')
  if (testInfo.project.name === 'iphone') {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('poutineNavBarActionTap', { detail: { id: '__overflow' } })))
  } else {
    await page.getByRole('button', { name: 'More actions' }).filter({ visible: true }).first().tap()
  }
  const menu = page.getByRole('menu').filter({ visible: true })
  for (const label of ['Details…', 'Extract flashcards']) {
    await expect(menu.getByRole('menuitem', { name: label })).toBeVisible()
  }
  await expect(menu.getByRole('menuitem', { name: 'Source' })).toHaveCount(0)
})

test('checklist items are round, 44 pt targets, dimmed when checked', async ({ page }) => {
  const editor = await openNote(page, 'Launch checklist')
  const items = editor.locator('li[role="checkbox"]')
  await expect(items).toHaveCount(4)
  const shape = await items.first().evaluate((item) => {
    const before = getComputedStyle(item, '::before')
    return { width: parseFloat(before.width), height: parseFloat(before.height), opacity: Number(getComputedStyle(item).opacity) || 1, checked: item.getAttribute('aria-checked') }
  })
  expect(shape.checked).toBe('true')
  expect(shape.width).toBeGreaterThanOrEqual(44)
  expect(shape.height).toBeGreaterThanOrEqual(44)
  const checkedColor = await items.first().evaluate((item) => getComputedStyle(item).color)
  const uncheckedColor = await items.nth(1).evaluate((item) => getComputedStyle(item).color)
  expect(checkedColor).not.toBe(uncheckedColor)
})

test('tapping below the text puts the caret at the end', async ({ page }) => {
  const editor = await openNote(page, 'Launch checklist')
  const content = editor.locator('.markdown-body-content[contenteditable]')
  const last = await content.locator(':scope > :last-child').boundingBox()
  await page.touchscreen.tap(last!.x + 40, last!.y + last!.height + 60)
  const atEnd = () => page.evaluate(() => {
    const selection = document.getSelection()
    const node = selection?.anchorNode
    const element = node instanceof Element ? node : node?.parentElement
    const block = element?.closest('.markdown-body-content[contenteditable] > *')
    const lastBlock = document.querySelector('.markdown-body-editor[data-chrome="notes"] .markdown-body-content[contenteditable] > :last-child')
    return Boolean(block && lastBlock && (block === lastBlock || lastBlock.contains(block)) && selection?.isCollapsed)
  })
  await expect.poll(atEnd).toBe(true)
  expect(await atEnd()).toBe(true)
})

test('sections collapse under their heading without changing the file', async ({ page }) => {
  const editor = await openNote(page, 'Budget table')
  const deposit = editor.locator('.markdown-body-content[contenteditable]').getByText('Deposit is due Friday.')
  await expect(deposit).toBeVisible()
  await editor.getByRole('button', { name: 'Collapse section Details' }).tap()
  await expect(deposit).toBeHidden()
  await expect(editor.locator('.markdown-body-content[contenteditable]').getByText('Follow up.')).toBeVisible()
  await editor.getByRole('button', { name: 'Expand section Details' }).tap()
  await expect(deposit).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).__poutineMobileHarnessVault.get('note/note_n1_table.md'))).toBe(tableNote)
})

test('tables are editable in place and save as GFM with only the edited cell changed', async ({ page }, testInfo) => {
  const editor = await openNote(page, 'Budget table')
  const table = editor.locator('table').first()
  await expect(table).toBeVisible()
  const wrapperScrolls = await table.evaluate((element) => {
    let node: Element | null = element
    while (node && !node.classList.contains('markdown-body-content')) {
      if (getComputedStyle(node).overflowX === 'auto') return true
      node = node.parentElement
    }
    return false
  })
  expect(wrapperScrolls, 'wide tables scroll horizontally').toBe(true)
  const cell = table.getByText('1200', { exact: true })
  await cell.tap()
  await page.keyboard.press('End')
  await page.keyboard.type('0')
  // The iPhone's pill in a table cell has Hide keyboard; the iPad (top toolbar) blurs the cell.
  if (testInfo.project.name === 'iphone') await page.locator('.note-keyboard-toolbar').getByRole('button', { name: 'Hide keyboard' }).tap()
  else await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  // The body is byte-identical except the edited cell (the front matter's updatedAt moves).
  const bodyOf = (file: string | undefined) => (file ?? '').split('+++\n').pop()
  const expected = bodyOf(tableNote.replace('| Venue | 1200 |', '| Venue | 12000 |'))
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).__poutineMobileHarnessVault.get('note/note_n1_table.md')).then(bodyOf), { timeout: 15_000 }).toBe(expected)
})

test('visual baseline: note view not typing and typing', async ({ page }, testInfo) => {
  // The sidebar's vault status ("Synced now") joins a moment after boot and shrinks the menu list, which
  // moves where the Notes tap scrolls it; a cold worker shot the menu before it, a warm one after.
  // Wait for it so both start from the same layout.
  if (testInfo.project.name === 'ipad') await expect(page.locator('.sidebar').getByText('Synced now')).toBeVisible()
  await openNote(page, 'Launch checklist')
  await expect(page.locator('.markdown-body-editor[data-chrome="notes"]').filter({ visible: true }).getByText('Alex Example, Morgan Sample')).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page).toHaveScreenshot('note-not-typing.png', { caret: 'hide', animations: 'disabled', maxDiffPixelRatio: 0.02 })
  await focusEditorAtEnd(page)
  await showNativeKeyboard(page, keyboardHeight)
  // The iPhone types with the keyboard pill; the iPad keeps its top toolbar.
  if (testInfo.project.name === 'iphone') await expect(page.locator('.note-keyboard-toolbar')).toBeVisible()
  await waitForMotionToSettle(page)
  await expect(page).toHaveScreenshot('note-typing.png', { caret: 'hide', animations: 'disabled', maxDiffPixelRatio: 0.02 })
})
