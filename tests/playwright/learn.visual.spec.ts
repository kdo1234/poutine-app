import { readFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { installPoutineAppHarness } from './appHarness'

// Mirrors app-layout.visual.spec.ts's convention: this repo doesn't keep pixel-diff baselines for
// Playwright visual specs (no `toHaveScreenshot`) — screenshots here are saved to disk (deterministic
// filenames under test-results/learn/) for a human to look at, and asserted only on byte size / basic
// layout, not pixel comparison.
const SCREENSHOT_DIR = 'test-results/learn'

const STABLE_SOFTMAX_SOLUTION = `def softmax(z):
    z_max = z.max(dim=-1, keepdim=True).values
    shifted = z - z_max
    e = torch.exp(shifted)
    return e / e.sum(dim=-1, keepdim=True)`

// The first page load builds the whole app in the dev server: measured at 25 s of a test's default 30 s.
test.describe.configure({ timeout: 90_000 })

async function openLearn(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Learn(?: \(\d+\))?$/i }).click()
  // Learn is loaded on first use and the dev server builds it then: measured at up to 5.4 s with two workers.
  await expect(page.locator('.learn-panel')).toBeVisible({ timeout: 30_000 })
  // A fresh vault has no packs installed (docs/learn/pack-contract.md §6): install the bundled one.
  const install = page.locator('.learn-pack-library').getByRole('button', { name: 'Install' })
  if (await install.isVisible().catch(() => false)) {
    await install.click()
    await expect(page.locator('.learn-path-view')).toBeVisible()
  }
}

async function openConceptFromPath(page: Page, title: string): Promise<Locator> {
  const pathView = page.locator('.learn-path-view')
  // Exact match: some concept titles are substrings of others (e.g. "Softmax" also matches
  // "Gradient of softmax + cross-entropy = p − y"), so a `hasText` substring filter is ambiguous.
  await pathView.locator('.learn-path-concept-row').filter({ has: page.getByText(title, { exact: true }) }).getByRole('button').click()
  const conceptView = page.locator('.learn-concept-view')
  await expect(conceptView.locator('.learn-concept-title')).toHaveText(title)
  return conceptView
}

async function replaceEditorContents(page: Page, editor: Locator, code: string): Promise<void> {
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await page.keyboard.insertText(code)
}

async function screenshot(page: Page, name: string): Promise<void> {
  const buffer = await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png` })
  expect(buffer.byteLength).toBeGreaterThan(5_000)
}

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
  // The quick-check sheet (and other overlays) slide/fade in over ~220ms (src/styles/motion.css);
  // without this a screenshot taken right after the triggering click can land mid-animation
  // (Playwright's actionability treats a `opacity: 0` mid-transition element as "visible", so the
  // sheet's own assertions pass before it's actually painted). `prefers-reduced-motion` collapses
  // the app's own animations to an instant duration (see the `@media (prefers-reduced-motion)` rule
  // in motion.css), giving deterministic screenshots.
  await page.emulateMedia({ reducedMotion: 'reduce' })
})

test('Path view, Concept Read/See tabs, and the quick-check sheet', async ({ page }) => {
  await openLearn(page)
  await screenshot(page, 'path-view')

  const conceptView = await openConceptFromPath(page, 'Softmax')
  await expect(conceptView.locator('.learn-concept-how .katex').first()).toBeVisible()
  // PLAN §16: why this matters, a question before the page, the worked example step by step.
  await expect(conceptView.locator('.learn-concept-why')).toContainText('Why this matters')
  await expect(conceptView.getByRole('region', { name: 'Before you read', exact: true })).toBeVisible()
  await expect(conceptView.locator('.learn-concept-worked-step')).toHaveCount(1)
  await conceptView.getByRole('button', { name: /^Next step/ }).click()
  await expect(conceptView.locator('.learn-concept-worked-step')).toHaveCount(2)
  await screenshot(page, 'concept-read-softmax')

  await conceptView.getByRole('tab', { name: 'See' }).click()
  await expect(conceptView.locator('.learn-viz-dist-row')).toHaveCount(3) // the running example: mat, rug, moon
  await screenshot(page, 'concept-see-distribution')

  // Quick check on a different (unfinished) concept, so this doesn't depend on Softmax's own state.
  await page.getByRole('button', { name: /Close tab Learn/i }).click()
  await openLearn(page)
  const bpeConceptView = await openConceptFromPath(page, 'Byte-Pair Encoding (BPE) tokenization')
  await bpeConceptView.getByRole('button', { name: 'Quiz me' }).click()
  const sheet = page.getByRole('dialog', { name: 'Quick check' })
  await expect(sheet).toBeVisible()
  await expect(sheet.locator('.learn-quick-check-card')).toHaveCount(2) // a quick check shows 2 of the page's cards
  await screenshot(page, 'quick-check-sheet')
})

test('Run tab with executed output', async ({ page }) => {
  test.setTimeout(240_000)

  await openLearn(page)
  const conceptView = await openConceptFromPath(page, 'Softmax')
  await conceptView.getByRole('tab', { name: 'Run' }).click()
  const runTab = conceptView.locator('.learn-concept-run-tab')

  await expect(runTab.locator('.learn-kernel-status')).toContainText('Python:', { timeout: 120_000 })

  const exerciseSection = runTab.locator('.learn-concept-exercise').filter({ has: page.getByRole('heading', { name: 'stable-softmax' }) })
  await replaceEditorContents(page, exerciseSection.getByLabel('stable-softmax exercise cell code editor'), STABLE_SOFTMAX_SOLUTION)
  await exerciseSection.getByRole('button', { name: 'Check' }).click()
  await expect(exerciseSection.getByText('Passed')).toBeVisible({ timeout: 30_000 })

  await exerciseSection.scrollIntoViewIfNeeded()
  await screenshot(page, 'concept-run-output')
})

test('Step recap and the trail visuals', async ({ page }) => {
  await openLearn(page)
  const recapView = await openConceptFromPath(page, 'Multi-head causal self-attention')
  const recap = recapView.getByRole('region', { name: 'Step 5 recap' })
  await recap.scrollIntoViewIfNeeded()
  await expect(recap).toContainText('Next: Step 6')
  await screenshot(page, 'step-recap')

  const visuals: [title: string, root: string, name: string][] = [
    ['Images as patches: pictures become tokens', '.learn-viz-patch-grid', 'trail-patch-grid'],
    ['Image tokens: vector quantization', '.learn-viz-codebook', 'trail-codebook-nearest'],
    ['Neural audio codecs: sound as tokens', '.learn-viz-codebook', 'trail-codebook-residual'],
    ['CLIP: matching images and text', '.learn-viz-similarity-grid', 'trail-similarity-grid'],
    ['Diffusion: making images by removing noise', '.learn-viz-denoise-2d', 'trail-denoise-2d'],
    ['Guidance: the prompt-strength knob', '.learn-viz-line', 'trail-guidance-arrows'],
    ['Spectrograms: sound as frequencies over time', '.learn-viz-spectrogram-builder', 'trail-spectrogram'],
    ['Video generation: spacetime patches', '.learn-viz-spacetime-patches', 'trail-spacetime-patches'],
    ['World models: imagine before you act', '.learn-viz-gridworld', 'trail-gridworld'],
  ]
  for (const [title, root, name] of visuals) {
    await page.getByRole('button', { name: /Close tab Learn/i }).click()
    await openLearn(page)
    const conceptView = await openConceptFromPath(page, title)
    await conceptView.getByRole('tab', { name: 'See' }).click()
    const visual = conceptView.locator(root)
    await expect(visual).toBeVisible()
    await expect(conceptView.locator('.learn-viz-error-box')).toHaveCount(0)
    await visual.scrollIntoViewIfNeeded()
    await screenshot(page, name)
  }
})


test('Glossary tooltip on a term another page explains', async ({ page }) => {
  await openLearn(page)
  const conceptView = await openConceptFromPath(page, 'Softmax')
  const term = conceptView.getByRole('button', { name: 'causal: glossary' })
  await term.scrollIntoViewIfNeeded()
  await term.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('self-attention / causal / decoder-only')
  await screenshot(page, 'glossary-tooltip')

  // Pinned by a click (the phone path), then followed to the page that explains it.
  await term.click()
  const link = tooltip.getByRole('button', { name: 'Explained in: Multi-head causal self-attention' })
  await expect(link).toBeVisible()
  await link.click()
  await expect(conceptView.locator('.learn-concept-title')).toHaveText('Multi-head causal self-attention')
  // The new page opens at its top, not at the old page's scroll position.
  await expect(conceptView.locator('.learn-concept-title')).toBeInViewport()
})

test('The GPT map and Explain it back (PLAN §16 slice D)', async ({ page }) => {
  // Grading may have to load the local model first (tens of seconds for a 27B model), so this test
  // gets more than the default 30 s overall; the grading step itself waits up to 120 s.
  test.setTimeout(180_000)
  await openLearn(page)
  await page.locator('.learn-panel-nav').getByRole('button', { name: 'Map', exact: true }).click()
  const map = page.locator('.learn-map-view')
  await expect(map.getByRole('list', { name: 'The GPT pipeline' })).toBeVisible()
  await map.getByRole('button', { name: /attention/ }).first().click()
  await screenshot(page, 'gpt-map')
  await map.locator('.learn-map-page', { hasText: /^Softmax$/ }).click()
  const conceptView = page.locator('.learn-concept-view')
  await expect(conceptView.locator('.learn-concept-title')).toHaveText('Softmax')

  // With a reachable model it grades the key points; without one it falls back to self-grading.
  const explain = conceptView.getByRole('region', { name: 'Explain it back' })
  await explain.scrollIntoViewIfNeeded()
  await explain.getByRole('textbox').fill('Exponentiate every score, then divide by the total so they sum to one.')
  await explain.getByRole('button', { name: 'Check my explanation' }).click()
  const selfGrade = explain.getByRole('group', { name: 'Grade yourself' })
  const saved = explain.getByRole('status')
  await expect(selfGrade.or(saved)).toBeVisible({ timeout: 120_000 })
  if (await selfGrade.isVisible()) await explain.getByRole('button', { name: 'Got it' }).click()
  await expect(saved).toContainText('Saved')
  await expect(explain.getByRole('list', { name: 'Key points' })).toBeVisible()
  await screenshot(page, 'explain-it-back')
})

test('Common mistake, Don\'t confuse, This confused me, Hard spots, Rebuild and Replay (PLAN §17)', async ({ page }) => {
  await openLearn(page)
  const conceptView = await openConceptFromPath(page, 'Softmax')

  // Item 3: the common mistake, then its correction.
  const mistake = conceptView.getByRole('region', { name: 'Common mistake' })
  await expect(mistake).toContainText("It's tempting to think:")
  await expect(mistake).toContainText('Actually:')

  // Item 4: the question first, the difference on a tap.
  const contrasts = conceptView.getByRole('region', { name: "Don't confuse" })
  await expect(contrasts).toContainText('softmax vs sigmoid')
  await contrasts.getByRole('button', { name: 'Show the difference' }).first().click()
  await expect(contrasts).toContainText('add up to 1')

  // Item 2: flag a passage; it lands in Hard spots.
  const flag = conceptView.getByRole('button', { name: 'This confused me' }).nth(1)
  await flag.click()
  await expect(flag).toHaveAttribute('aria-pressed', 'true')
  await mistake.scrollIntoViewIfNeeded()
  await screenshot(page, 'common-mistake-and-flag')

  await page.locator('.learn-panel-back').click()
  await page.locator('.learn-path-actions').getByRole('button', { name: 'Hard spots' }).click()
  const passages = page.getByRole('region', { name: 'Passages that confused you' })
  await expect(passages).toContainText('Softmax')
  await screenshot(page, 'hard-spots')
  await passages.getByRole('button', { name: /^Remove:/ }).click()
  await expect(passages).toContainText('Nothing marked.')

  // Item 5: rebuild the last phase-4 task from memory, with the real kernel.
  await page.getByRole('tab', { name: 'Path', exact: true }).click()
  await page.getByRole('group', { name: 'Phase 4: rebuild from memory' }).getByRole('button', { name: /Quantize a block of weights/ }).click()
  const rebuild = page.locator('.learn-rebuild')
  await rebuild.getByRole('button', { name: 'Hint (1 of 3)' }).click()
  await expect(rebuild.getByRole('list', { name: 'Hints' })).toContainText('codes run from')
  await replaceEditorContents(page, rebuild.locator('.cm-content'), `def quantize(w, bits=4):
    levels = 2 ** (bits - 1) - 1
    scale = w.abs().max() / levels
    return (w / scale).round().clamp(min=-levels, max=levels), scale

def dequantize(codes, scale):
    return codes * scale`)
  await rebuild.getByRole('button', { name: 'Check' }).click()
  await expect(rebuild.getByRole('status')).toContainText('Rebuilt, with hints.', { timeout: 120_000 })
  await screenshot(page, 'rebuild-from-memory')
  await page.locator('.learn-panel-back').click()
  await expect(page.getByRole('group', { name: 'Phase 4: rebuild from memory' })).toContainText('rebuilt')

  // Item 7: replay the running example on the Map.
  await page.locator('.learn-panel-nav').getByRole('button', { name: 'Map', exact: true }).click()
  await page.getByRole('button', { name: 'Replay "the cat sat on the"' }).click()
  const replay = page.getByRole('region', { name: 'Replay' })
  await expect(replay).toContainText('Step 1 of 13 · text')
  await replay.getByRole('button', { name: 'Next' }).click()
  await expect(replay).toContainText('[0, 1, 2, 3, 0]')
  await screenshot(page, 'map-replay')
})

test('The §18 pages: every Read tab and visual renders (JEPA, 3D scenes, decision models)', async ({ page }) => {
  test.setTimeout(180_000)
  const pages = [
    'Masked prediction: learning by filling in blanks',
    'Representation collapse: when every answer is the same',
    'JEPA: predicting meaning, not pixels',
    'Camera projection: from 3D points to pixels',
    'Alpha compositing: stacking see-through layers',
    'Differentiable rendering: fixing a picture by gradient',
    'NeRF: a scene stored in a network',
    'Gaussian splatting: scenes as soft blobs',
    'Classification heads: a fixed menu of answers',
    'Calibration: does 80% sure mean 80% right?',
    'Parallel decoding: every answer in one pass',
    'Decision models: typed answers, not text (Jev)',
  ]
  for (const title of pages) {
    const close = page.getByRole('button', { name: /Close tab Learn/i })
    if (await close.count()) await close.click()
    await openLearn(page)
    const conceptView = await openConceptFromPath(page, title)
    await expect(conceptView.getByRole('region', { name: 'Common mistake' })).toBeVisible()
    await expect(conceptView.getByRole('region', { name: 'Before you read', exact: true })).toBeVisible()
    await conceptView.getByRole('tab', { name: 'See' }).click()
    await expect(conceptView.locator('.learn-viz-error-box')).toHaveCount(0)
    await expect(conceptView.locator('[class*="learn-viz"]').first()).toBeVisible()
  }
})

test('The §19 pages: every Read tab and visual renders (inside, architectures, APIs, retrieval)', async ({ page }) => {
  test.setTimeout(240_000)
  const pages = [
    'Induction heads: how attention copies patterns',
    'Superposition: more features than dimensions',
    'Sparse autoencoders: pulling features apart',
    'Evals: measuring what a model can do',
    'State-space models: a fixed-size memory (Mamba)',
    'FlashAttention: exact attention in fast memory',
    'Diffusion language models: text by un-masking',
    'Test-time compute: thinking longer to answer better',
    'Chat APIs: messages in, tokens out',
    'API features: tools, structured output, caching, batches',
    'Embedding search: finding text by meaning',
    'Keyword search: BM25 and the inverted index',
    'Vector indexes: a graph for fast nearest neighbours (HNSW)',
    'Reranking: a second, closer look',
    'Knowledge graphs: facts as nodes and edges',
    'RAG pipelines: chunk, retrieve, rerank, answer',
    'GraphRAG: retrieval over a knowledge graph',
  ]
  for (const title of pages) {
    const close = page.getByRole('button', { name: /Close tab Learn/i })
    if (await close.count()) await close.click()
    await openLearn(page)
    const conceptView = await openConceptFromPath(page, title)
    await expect(conceptView.getByRole('region', { name: 'Common mistake' })).toBeVisible()
    await conceptView.getByRole('tab', { name: 'See' }).click()
    await expect(conceptView.locator('.learn-viz-error-box')).toHaveCount(0)
    await expect(conceptView.locator('[class*="learn-viz"]').first()).toBeVisible()
  }
})


test('Learn more elsewhere: outside explainers open in a new window (PLAN §20)', async ({ page }) => {
  await openLearn(page)
  const conceptView = await openConceptFromPath(page, 'Softmax')
  const explainers = conceptView.getByRole('region', { name: 'Learn more elsewhere' })
  await explainers.scrollIntoViewIfNeeded()
  const links = explainers.getByRole('link')
  await expect(links).toHaveCount(3)
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('href', /^https:\/\//)
    await expect(link).toHaveAttribute('target', '_blank')
  }
  await expect(explainers).toContainText('3Blue1Brown')
  await screenshot(page, 'learn-explainers')
})

test('Three courses: the switcher shows each course from its own start (PLAN §21)', async ({ page }) => {
  await openLearn(page)
  const courses = page.getByRole('group', { name: 'Course' })
  await expect(courses.getByRole('button')).toHaveText(['Models', 'Hardware', 'Software'])

  await courses.getByRole('button', { name: 'Hardware' }).click()
  const pathView = page.locator('.learn-path-view')
  await expect(pathView.locator('.learn-path-course-title')).toHaveText('Hardware and CUDA')
  await expect(page.locator('.learn-panel-nav').getByRole('button', { name: 'Map' })).toHaveCount(0)
  await screenshot(page, 'learn-course-hardware')
  const conceptView = await openConceptFromPath(page, 'A GPU in one picture: thousands of small cores and fast memory')
  const hardwareConcepts = learnPackConceptCounts().hardware
  await expect(conceptView.locator('.learn-concept-position')).toHaveText(`Step 0 · 1 of ${hardwareConcepts}`)
  await page.getByRole('button', { name: '← Path' }).click()

  await courses.getByRole('button', { name: 'Software' }).click()
  await expect(pathView.locator('.learn-path-course-title')).toHaveText('AI infrastructure software')
  await screenshot(page, 'learn-course-software')

  await courses.getByRole('button', { name: 'Models' }).click()
  await expect(pathView.locator('.learn-path-course-title')).toHaveText('How AI models work')
  await expect(page.locator('.learn-panel-nav').getByRole('button', { name: 'Map' })).toHaveCount(1)
})

/** Concepts per course in the generated pack: the counts the path view shows, so the spec does not pin them. */
function learnPackConceptCounts(): Record<string, number> {
  const pack = JSON.parse(readFileSync('src/learn/pack/learnPack.generated.json', 'utf8')) as { concepts: Array<{ course: string }> }
  const counts: Record<string, number> = {}
  for (const concept of pack.concepts) counts[concept.course] = (counts[concept.course] ?? 0) + 1
  return counts
}

test('The §21 pages: every new page in all three courses renders its Read tab and visual', async ({ page }) => {
  test.setTimeout(900_000)
  const pack = JSON.parse(readFileSync('src/learn/pack/learnPack.generated.json', 'utf8')) as {
    courses: Array<{ id: string; short: string }>
    concepts: Array<{ id: string; title: string; course: string; realCode?: string }>
  }
  const newModelsPages = ['beam-search', 'attention-sinks', 'rejection-sampling', 'constitutional-ai', 'data-curation', 'long-context', 'continuous-batching', 'paged-attention', 'full-duplex-speech', 'fourier-features', 'conformal-prediction', 'logit-lens', 'circuit-tracing']
  const pages = pack.concepts.filter((concept) => concept.course !== 'models' || newModelsPages.includes(concept.id))
  // Every named new Models page is in the pack; the other two courses are taken whole.
  expect(pages.filter((concept) => concept.course === 'models').map((concept) => concept.id).sort()).toEqual([...newModelsPages].sort())
  for (const concept of pages) {
    const close = page.getByRole('button', { name: /Close tab Learn/i })
    if (await close.count()) await close.click()
    await openLearn(page)
    const short = pack.courses.find((course) => course.id === concept.course)!.short
    await page.getByRole('group', { name: 'Course' }).getByRole('button', { name: short }).click()
    const conceptView = await openConceptFromPath(page, concept.title)
    await expect(conceptView.getByRole('region', { name: 'Common mistake' })).toBeVisible()
    await expect(conceptView.getByRole('region', { name: 'Learn more elsewhere' })).toBeVisible()
    if (concept.realCode) await expect(conceptView.getByRole('region', { name: 'Real code' })).toBeVisible()
    await conceptView.getByRole('tab', { name: 'See' }).click()
    await expect(conceptView.locator('.learn-viz-error-box')).toHaveCount(0)
    await expect(conceptView.locator('[class*="learn-viz"]').first()).toBeVisible()
  }
})
