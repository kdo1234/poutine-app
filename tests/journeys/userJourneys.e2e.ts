// PERF-1: how long the everyday things take in the real built app, on a large vault: start, open a
// note, type, save, search. `npm run test:journeys` (docs/performance.md). Run it on an otherwise
// idle computer. Budgets are per system in config/journey-budgets.json.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { arch, cpus, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { hostPlatform } from '../../electron/platform/host'
import { objectAutosaveDelayMs } from '../../src/app/uiText'
import { markdownCommitDelayMs } from '../../src/domain/largeNoteBudget'
import { seedLargeVault } from '../../scripts/lib/largeVault.mjs'
import budgetFile from '../../config/journey-budgets.json' with { type: 'json' }
import { expect, test } from '../electron/electronTest'
import { clickListRowTitle, launchPoutine, removeTempRoot, repoRoot, testControl } from '../electron/electronHarness'
import { installMeter, keyPaintTimes, longestBlockSince, pageNow, percentile, timeToShown, windowIdle } from './journeyMeter'
import { budgetProblems, type JourneyBudgets, type JourneyResults } from './journeyBudgets'

const objects = Number(process.env.POUTINE_JOURNEY_OBJECTS ?? 10_000)
const samples = Number(process.env.POUTINE_JOURNEY_SAMPLES ?? 12)
/** The app's two deliberate waits before a save starts: the editor passes typing on after one quiet
 *  stretch (src/domain/largeNoteBudget.ts), and the autosave waits for another (src/app/uiText.tsx). */
const savePausesMs = markdownCommitDelayMs(0) + objectAutosaveDelayMs()
const pad = (value: number) => String(value).padStart(5, '0')

const results: JourneyResults = {}
const note = (name: string, values: number[]) => {
  if (process.env.POUTINE_JOURNEY_VERBOSE === '1') console.log(`SAMPLES ${name}: ${values.map(Math.round).join(' ')}`)
  results[name] = { p50: Math.round(percentile(values, 0.5)), p95: Math.round(percentile(values, 0.95)), samples: values.length }
}

test(`the everyday journeys on a ${objects}-object vault`, async () => {
  test.setTimeout(900_000)
  const root = mkdtempSync(join(tmpdir(), 'poutine-journeys-'))
  const vaultPath = join(root, 'vault')
  mkdirSync(vaultPath)
  const counts = seedLargeVault(vaultPath, { objects })
  const socket = join(root, 'control.sock')
  const launch = () => launchPoutine({ vault: 'empty', root, env: { POUTINE_TEST_CONTROL_SOCKET: socket } })
  const idle = () => testControl(socket, 'index-service.idle')

  // The first open builds the index; it is not a journey measured here (the performance suite has it).
  const first = await launch()
  await idle()
  await first.close()

  const starts: number[] = []
  for (let round = 0; round < 3; round += 1) {
    const startedAt = Date.now()
    const again = await launch()
    starts.push(Date.now() - startedAt)
    await idle()
    await again.close()
  }
  note('start the app', starts)

  const app = await launch()
  try {
    const { page } = app
    await installMeter(page)
    /** The index has nothing left to do and the window has had an idle moment. */
    const settled = async () => { await idle(); await windowIdle(page) }
    await settled()

    note('show the notes list', [await timeToShown(page, { selector: '.dock-row .dock-row-title', text: 'Meeting notes' }, () => page.getByRole('button', { name: 'Notes', exact: true }).click())])
    const search = page.getByRole('searchbox', { name: 'Search notes' }).first()
    const list = page.getByRole('region', { name: 'Notes' }).first()

    const titles = '.dock-row .dock-row-title'
    // Search: the last digit of a note's number, timed from that key to the list showing the new results.
    const searches: number[] = []
    const opens: number[] = []
    for (let round = 0; round < samples; round += 1) {
      const wanted = `Meeting notes ${pad((round * 197 + 41) % (counts.notes - 10))}`
      // Every sample starts from the same screen: the notes list alone, with no note open beside it.
      await page.getByRole('button', { name: 'Close Tabs', exact: true }).click()
      await page.getByText('Close All Tabs', { exact: true }).click()
      await page.getByRole('button', { name: 'Notes', exact: true }).click()
      if (!(await search.isVisible())) await list.getByRole('button', { name: /search/iu }).first().click()
      const partial = wanted.slice(0, -1)
      await search.fill(partial)
      // All but the last digit matches ten notes or more, and the whole number far fewer, so the
      // new results are on screen once the wanted row is among fewer than ten. The partial search
      // has answered once every row holds its digits.
      const digits = partial.split(' ').at(-1)!
      await expect.poll(async () => {
        const rows = await list.locator('.dock-row').allTextContents()
        return rows.length >= 10 && rows.every((row) => row.includes(digits))
      }).toBe(true)
      await settled()
      await search.focus()
      await page.keyboard.press('End')
      searches.push(await timeToShown(page, { selector: titles, text: wanted, fewerThan: 10 }, () => page.keyboard.type(wanted.slice(-1))))
      await settled()
      // Open: from the click on the row to the note's text in the editor.
      const row = list.locator('.dock-row').filter({ hasText: wanted }).first()
      opens.push(await timeToShown(page, { selector: '[aria-label="Note body"]', text: `Discussed the plan for project` }, () => clickListRowTitle(row)))
      await settled()
    }
    note('search the notes list', searches)
    // The first one after a start pays the editor's first-time setup, so it is its own journey.
    note('open the first note after start', opens.slice(0, 1))
    note('open a note', opens.slice(1))

    // Type into the open note, at a quick typist's pace.
    const editor = page.locator('[aria-label="Note body"]').last()
    await editor.getByText('Discussed the plan', { exact: false }).first().click()
    await page.keyboard.press('End')
    const typedFrom = await pageNow(page)
    const paints = await keyPaintTimes(page, () => page.keyboard.type(' the quick brown fox jumps over the lazy dog and keeps on running past the long fence', { delay: 70 }))
    note('type a character', paints)
    note('longest freeze while typing', [await longestBlockSince(page, typedFrom)])

    // Save: from the last key until the file on disk holds the text, whole and without the two waits.
    const noteFiles = join(vaultPath, 'note')
    const saves: number[] = []
    const totals: number[] = []
    const freezes: number[] = []
    let openFile = ''
    for (let round = 0; round < samples; round += 1) {
      const marker = `saved${round}marker`
      const from = await pageNow(page)
      await page.keyboard.type(` ${marker}`)
      const lastKeyAt = Date.now()
      await expect.poll(() => {
        const candidates = openFile ? [openFile] : readdirSync(noteFiles)
        const found = candidates.find((name) => readFileSync(join(noteFiles, name), 'utf8').includes(marker))
        if (found) openFile = found
        return Boolean(found)
      }, { timeout: 30_000, intervals: [10] }).toBe(true)
      totals.push(Date.now() - lastKeyAt)
      saves.push(Math.max(0, Date.now() - lastKeyAt - savePausesMs))
      await settled()
      freezes.push(await longestBlockSince(page, from))
    }
    // The first save finds which file is open by reading every note, so it is not a sample.
    note('save work, without the waits', saves.slice(1))
    note('last key to saved on disk', totals.slice(1))
    note('longest freeze around a save', freezes.slice(1))

    // The command palette.
    const palettes: number[] = []
    for (let round = 0; round < samples; round += 1) {
      await page.locator('body').click({ position: { x: 2, y: 2 } })
      palettes.push(await timeToShown(page, { selector: '[role="combobox"][aria-label="Search commands"]' }, () => page.keyboard.press('ControlOrMeta+k')))
      await page.keyboard.press('Escape')
      await expect(page.getByRole('combobox', { name: 'Search commands' })).toBeHidden()
      await windowIdle(page)
    }
    note('open the command palette', palettes)
  } finally {
    await app.close()
  }

  const report = { platform: hostPlatform(), arch: arch(), processors: cpus().length, objects, measuredAt: new Date().toISOString(), journeys: results }
  const out = resolve(repoRoot, process.env.POUTINE_JOURNEY_REPORT ?? `test-results/journeys-${hostPlatform()}.json`)
  mkdirSync(resolve(out, '..'), { recursive: true })
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
  console.log(`\n${objects} objects on ${hostPlatform()} (${cpus().length} processors), milliseconds:`)
  for (const [name, row] of Object.entries(results)) console.log(`  ${name.padEnd(34)} typical ${String(row.p50).padStart(6)}   slow (p95) ${String(row.p95).padStart(6)}   n=${row.samples}`)
  removeTempRoot({ root })

  if (process.env.POUTINE_JOURNEY_RECORD === '1') return
  expect(budgetProblems(budgetFile as JourneyBudgets, hostPlatform(), objects, results)).toEqual([])
})
