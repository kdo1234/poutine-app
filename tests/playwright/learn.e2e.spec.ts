import type { Locator, Page } from '@playwright/test'
import { expect, test } from './invariantFixture'
import { installPoutineAppHarness } from './appHarness'

// The solution for the softmax concept's first exercise (packs/ai/content/concepts/softmax/concept.md,
// mirrored in src/learn/pack/learnPack.generated.json under concepts[].exercises). Kept in sync manually —
// this is the pack's own `[[cards]] type = "code" exercise = "stable-softmax"` solution block, and the
// generated pack's hidden test is written to pass on this exact solution and fail on the blank starter.
const STABLE_SOFTMAX_SOLUTION = `def softmax(z):
    z_max = z.max(dim=-1, keepdim=True).values
    shifted = z - z_max
    e = torch.exp(shifted)
    return e / e.sum(dim=-1, keepdim=True)`

async function openLearn(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Learn(?: \(\d+\))?$/i }).click()
  // A worker's first open makes the dev server compile the lazy Learn panel, which alone can pass 5 s.
  await expect(page.locator('.learn-panel')).toBeVisible({ timeout: 60_000 })
  // A fresh vault has no packs installed (docs/learn/pack-contract.md §6): install the bundled one.
  const install = page.locator('.learn-pack-library').getByRole('button', { name: 'Install' })
  if (await install.isVisible().catch(() => false)) {
    await install.click()
    await expect(page.locator('.learn-path-view')).toBeVisible()
  }
}

async function closeAndReopenLearn(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Close tab Learn/i }).click()
  await openLearn(page)
}

/** Replaces a CodeMirror (via CodeTextEditor) cell's whole contents, using `insertText` so multi-line
 * code lands verbatim (a real `type()` would trigger the Python mode's Enter-triggered auto-indent and
 * double up the solution's own leading whitespace). */
async function replaceEditorContents(page: Page, editor: Locator, code: string): Promise<void> {
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await page.keyboard.insertText(code)
}

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
})

test('Learn path view, browse/search, concept Read/See/Run tabs, and the real Pyodide kernel', async ({ page }) => {
  test.setTimeout(300_000)

  await openLearn(page)

  // --- 1. Path view: Phase 1, steps and concepts in path order, status dots, Continue ---
  const pathView = page.locator('.learn-path-view')
  await expect(pathView.getByRole('heading', { name: 'Phase 1', exact: true })).toBeVisible()
  await expect(pathView.locator('.learn-path-concept-title').first()).toHaveText('The whole GPT in one picture')
  await expect(page.locator('.learn-panel').getByRole('button', { name: 'Continue', exact: true })).toBeVisible()
  await expect(page.locator('.learn-panel').getByRole('button', { name: /Review · \d+ due/ })).toBeVisible()

  const firstConceptRow = pathView.locator('.learn-path-concept-row', { hasText: 'The whole GPT in one picture' })
  await expect(firstConceptRow.locator('.learn-status-dot')).toHaveAttribute('aria-label', 'Not started')

  // Softmax lives under the attention step, in path order after the earlier concepts.
  const attentionStep = pathView.locator('.learn-path-step', {
    has: page.getByRole('heading', { name: '5. Attention', exact: true }),
  })
  await expect(attentionStep.locator('.learn-path-concept-title', { hasText: 'Softmax' })).toBeVisible()

  // --- 2. Browse/Search: "attention" search, a filter narrows results, clicking a result opens Concept view ---
  await page.locator('.learn-panel-nav').getByRole('button', { name: 'Browse' }).click()
  const browseView = page.locator('.learn-browse-view')
  await browseView.getByRole('searchbox', { name: 'Search concepts' }).fill('attention')

  const resultRows = browseView.locator('.learn-browse-result-row')
  await expect(resultRows).not.toHaveCount(0)
  const unfilteredCount = await resultRows.count()
  await expect(browseView.getByRole('button', { name: /Attention: query, key, value/ })).toBeVisible()
  await expect(browseView.getByRole('button', { name: /Multi-head causal self-attention/ })).toBeVisible()
  await expect(browseView.getByRole('button', { name: /Multi-head latent attention/ })).toBeVisible()
  await expect(browseView.getByRole('button', { name: /Cross-attention/ })).toBeVisible()

  // Phase filter narrows the result set (multi-head latent attention is phase 4).
  await browseView.getByLabel('Phase').selectOption({ label: 'Phase 1' })
  await expect(resultRows).not.toHaveCount(unfilteredCount)
  await expect(browseView.getByRole('button', { name: /Multi-head latent attention/ })).toHaveCount(0)
  await expect(browseView.getByRole('button', { name: /Attention: query, key, value/ })).toBeVisible()
  await browseView.getByLabel('Phase').selectOption({ label: 'All phases' })

  // Search for Softmax and open it from Browse.
  await browseView.getByRole('searchbox', { name: 'Search concepts' }).fill('softmax')
  await browseView.getByRole('button', { name: / Softmax Step 5 / }).click()

  const conceptView = page.locator('.learn-concept-view')
  await expect(conceptView.locator('.learn-concept-title')).toHaveText('Softmax')

  // --- 3. Concept view (Read tab): the v8 sections, rendered KaTeX, and the year/paper chips ---
  await expect(conceptView.locator('.learn-concept-sentence')).toContainText('Turns scores into probabilities')
  await expect(conceptView.locator('.learn-concept-how .katex').first()).toBeVisible()
  await expect(conceptView.locator('.learn-concept-name-note')).toContainText('Hard max picks one winner')

  const chips = conceptView.locator('.learn-concept-chips')
  await chips.getByRole('button', { name: '1990' }).click()
  await expect(conceptView.getByText('First appeared in 1990.')).toBeVisible()
  await chips.getByRole('button', { name: /Bridle et al\./ }).click()
  await expect(conceptView.getByText('Probabilistic Interpretation of Feedforward Classification Network Outputs', { exact: false })).toBeVisible()

  // --- See tab: distribution viz renders bars; the temperature slider changes a displayed probability ---
  await conceptView.getByRole('tab', { name: 'See' }).click()
  const distRows = conceptView.locator('.learn-viz-dist-row')
  await expect(distRows).toHaveCount(3) // the running example: mat, rug, moon
  const rugRow = distRows.filter({ hasText: 'rug' })
  const probBefore = await rugRow.locator('.learn-viz-dist-value').textContent()

  const temperatureSlider = conceptView.locator('.learn-viz-controls input[type="range"]')
  await temperatureSlider.click()
  await temperatureSlider.press('Home') // jumps the range input to its min (lowest temperature)
  const probAfter = await rugRow.locator('.learn-viz-dist-value').textContent()
  expect(probAfter).not.toEqual(probBefore)

  // --- 4. Run tab: real Pyodide kernel in Chrome (generous timeout for first init) ---
  await conceptView.getByRole('tab', { name: 'Run' }).click()
  const runTab = conceptView.locator('.learn-concept-run-tab')

  await expect(runTab.getByText('From the reference implementation (read-only)')).toBeVisible()
  const referenceCell = runTab.locator('.notebook-cell-reference').first()
  await expect(referenceCell.getByLabel(/Reference cell \d+ code editor/)).toBeVisible()
  await expect(referenceCell.getByRole('button', { name: 'Run cell' })).toHaveCount(0)

  await expect(runTab.locator('.learn-kernel-status')).toContainText('Python:', { timeout: 120_000 })

  // The seeded starter cell (`import gpt2_reference as ref`) runs without error. Its "Run cell"
  // button only becomes interactive on hover/focus-within (CodeTextEditor's shared hover-reveal
  // actions overlay) — click into the editor first, exactly as a real user would before running it,
  // so the button is actually visible/interactive rather than sitting behind the CodeMirror content
  // at opacity 0 with pointer-events: none.
  const starterCell = runTab.locator('.notebook-cell').filter({ has: page.getByLabel('Notebook cell 1 code editor') })
  await starterCell.getByLabel('Notebook cell 1 code editor').click()
  await starterCell.getByRole('button', { name: 'Run cell' }).click()
  await expect(runTab.locator('.learn-kernel-status')).toContainText('Python: ready', { timeout: 120_000 })
  await expect(starterCell.locator('.notebook-cell-output-error')).toHaveCount(0)

  // Add a cell, type a small expression, run it, and see its output.
  await runTab.getByRole('button', { name: 'Add cell' }).click()
  const secondCell = runTab.locator('.notebook-cell').filter({ has: page.getByLabel('Notebook cell 2 code editor') })
  await replaceEditorContents(page, secondCell.getByLabel('Notebook cell 2 code editor'), 'print(2 + 2)')
  await secondCell.getByRole('button', { name: 'Run cell' }).click()
  await expect(secondCell.locator('.notebook-cell-output-stream')).toContainText('4', { timeout: 30_000 })

  // --- v9 sandbox (PLAN §14.3) against the real kernel ---
  // S3: step through a small loop; the trace panel shows each step's variables.
  await replaceEditorContents(page, secondCell.getByLabel('Notebook cell 2 code editor'), 'total = 0\nfor i in range(3):\n    total += i')
  await secondCell.getByRole('button', { name: 'Step through' }).click()
  const tracePanel = secondCell.getByRole('region', { name: 'Step through' })
  await expect(tracePanel.getByText(/^Step 1 of \d+/)).toBeVisible({ timeout: 30_000 })
  await tracePanel.getByRole('slider').press('End')
  await expect(tracePanel.getByRole('row', { name: /^total/ })).toContainText('3')
  await tracePanel.getByRole('button', { name: 'Stop stepping' }).click()

  // S2 + S4: a slider re-runs the cell, and a tensor result shows its shape badge.
  await replaceEditorContents(page, secondCell.getByLabel('Notebook cell 2 code editor'), 'n = 3  # @slider 1..6\nx = torch.ones(2, n)\nx')
  const sizeSlider = secondCell.getByRole('slider', { name: /n/ })
  await sizeSlider.focus()
  await sizeSlider.press('ArrowRight')
  await expect(secondCell.getByRole('button', { name: /Tensor \(2, 4\) \(T, C\)/ })).toBeVisible({ timeout: 30_000 })

  // S5: a shape error is explained in plain English, with the traceback one click away.
  await replaceEditorContents(page, secondCell.getByLabel('Notebook cell 2 code editor'), 'torch.ones(4, 3) @ torch.ones(4, 3)')
  await secondCell.getByRole('button', { name: 'Run cell' }).click()
  const explained = secondCell.locator('.notebook-cell-output-error')
  await expect(explained).toContainText('the inner sizes must match — here they are 3 and 4', { timeout: 30_000 })
  await expect(explained.getByRole('button', { name: 'Show the full error' })).toBeVisible()

  // The exercise's Check button: a renamed function is explained in plain English (PLAN §15.6)...
  const exerciseSection = runTab.locator('.learn-concept-exercise').filter({ has: page.getByRole('heading', { name: 'stable-softmax' }) })
  await replaceEditorContents(page, exerciseSection.getByLabel('stable-softmax exercise cell code editor'), 'def my_softmax(z):\n    return z')
  await exerciseSection.getByRole('button', { name: 'Check' }).click()
  await expect(exerciseSection.getByText('The check ran your code and hit an error:')).toBeVisible({ timeout: 30_000 })
  await expect(exerciseSection.locator('.notebook-error-summary')).toContainText('The check calls softmax, but your code no longer defines it')

  // ...and with the correct solution pasted, it reports a pass.
  await replaceEditorContents(page, exerciseSection.getByLabel('stable-softmax exercise cell code editor'), STABLE_SOFTMAX_SOLUTION)
  await exerciseSection.getByRole('button', { name: 'Check' }).click()
  await expect(exerciseSection.getByText('Passed')).toBeVisible({ timeout: 30_000 })

  // --- 6. A snapshot-backed visualization: the See tab renders real attention weights bundled with the pack ---
  await closeAndReopenLearn(page)
  await page.locator('.learn-panel-nav').getByRole('button', { name: 'Browse' }).click()
  await page.locator('.learn-browse-view').getByRole('searchbox', { name: 'Search concepts' }).fill('attention')
  await page.getByRole('button', { name: /Attention: query, key, value Step/ }).click()

  const attentionConceptView = page.locator('.learn-concept-view')
  await expect(attentionConceptView.locator('.learn-concept-title')).toHaveText('Attention: query, key, value')
  await attentionConceptView.getByRole('tab', { name: 'See' }).click()

  const matrixTable = attentionConceptView.locator('.learn-viz-matrix-table')
  await expect(matrixTable).toBeVisible({ timeout: 120_000 })
  await expect(matrixTable.locator('.learn-viz-matrix-cell')).not.toHaveCount(0)
})

test('Quiz: an explicit action that marks the concept done; the pager never quizzes', async ({ page }) => {
  const FIRST = 'The whole GPT in one picture'
  const SECOND = 'Byte-Pair Encoding (BPE) tokenization'
  await openLearn(page)

  const pathView = page.locator('.learn-path-view')
  await pathView.locator('.learn-path-concept-row', { hasText: FIRST }).getByRole('button').click()

  const conceptView = page.locator('.learn-concept-view')
  await expect(conceptView.locator('.learn-concept-title')).toHaveText(FIRST)

  // The pager moves on without interrupting: no quiz, and the next concept opens on Read.
  await conceptView.getByRole('button', { name: `Next: ${SECOND}`, exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Quick check' })).toBeHidden()
  await expect(conceptView.locator('.learn-concept-title')).toHaveText(SECOND)
  await expect(conceptView.getByRole('tab', { name: 'Read' })).toHaveAttribute('aria-selected', 'true')

  // Back to the first concept, and quiz it deliberately.
  await conceptView.getByRole('button', { name: `Previous: ${FIRST}`, exact: true }).click()
  await expect(conceptView.locator('.learn-concept-title')).toHaveText(FIRST)
  await conceptView.getByRole('button', { name: 'Quiz me' }).click()

  const sheet = page.getByRole('dialog', { name: 'Quick check' })
  await expect(sheet).toBeVisible()
  const cards = sheet.locator('.learn-quick-check-card')
  await expect(cards).toHaveCount(2)

  // Card 1 is a "name" card: reveal, then grade.
  await cards.nth(0).getByRole('button', { name: 'Show answer' }).click()
  await cards.nth(0).getByRole('button', { name: 'Good' }).click()

  // Card 2 is an "order" card: place the pipeline's stations in order, then check.
  const orderCard = cards.nth(1)
  for (const item of ['text', 'tokens', 'vectors', 'transformer blocks', 'probabilities', 'next token']) {
    await orderCard.getByRole('button', { name: `Place “${item}”`, exact: true }).click()
  }
  await orderCard.getByRole('button', { name: 'Check' }).click()
  await expect(orderCard.getByText('Right order.')).toBeVisible()

  await sheet.getByRole('button', { name: 'Mark concept done' }).click()
  // The sheet closes after the cards, each review and the done mark are written, one after another: about 4 s with two
  // workers (this harness's writes cross to node), which a default 5 s wait lost under any more load.
  await expect(sheet).toBeHidden({ timeout: 60_000 })
  // Finishing the quiz stays on the concept — moving on is the pager's job.
  await expect(conceptView.locator('.learn-concept-title')).toHaveText(FIRST)

  // Reopening the Learn panel resets to the Path view (no in-app back button on desktop) — the
  // previously-current concept should now show as done.
  await closeAndReopenLearn(page)
  const doneRow = page.locator('.learn-path-concept-row', { hasText: FIRST })
  // Done, plus the recall of its cards (PLAN.md §14.2 M7), e.g. "Done · recall 67%".
  await expect(doneRow.locator('.learn-status-dot')).toHaveAttribute('aria-label', /^Done\b/)
})
