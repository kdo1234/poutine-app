// Opt-in Mac usability audit: every surface in ./surfaces.ts, light + dark, at a small and
// a large window size. For each: a screenshot, the layout lint (tests/support/layoutLint.ts),
// console errors, native dialogs and the workspace error boundary. One test per surface,
// sharing one app; each surface is logged to <out>/<phase>/surfaces.jsonl as soon as it is
// done, so a failure or timeout records and moves on and a re-run resumes (./auditRun.ts).
// Writes
//   <out>/<phase>/<size>-<theme>/<surface>.png
//   <out>/<phase>/surfaces.jsonl, findings.json, summary.md (deduplicated by surface)
//   <out>/<phase>/settings-sections/*.png + settings-sections.md
// Env: POUTINE_UX_AUDIT_OUT (default test-results/ux-audit), POUTINE_UX_AUDIT_PHASE
// (default "run"), POUTINE_UX_AUDIT_ONLY (regex on surface ids), POUTINE_UX_AUDIT_SIZES
// ("1024x700,1600x1000"), POUTINE_UX_AUDIT_THEMES ("light,dark"), POUTINE_UX_AUDIT_ARIA=1
// (also save each surface's accessibility snapshot).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '../electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from '../electronHarness'
import { formatLayoutFindings, lintLayout, type LayoutFinding } from '../../support/layoutLint'
import { auditLog, auditOnly, auditPhase, auditPhaseDir, auditStepTimeoutMs } from './auditRun'
import { auditSurfaces, resetWorkspace } from './surfaces'
import { pushToMapList } from '../../../src/domain/mapList'
import { at } from '../../../src/test/at'

const sizes = (process.env.POUTINE_UX_AUDIT_SIZES ?? '1024x700,1600x1000').split(',').map((value) => {
  const parts = value.split('x').map(Number)
  return { label: value, width: at(parts, 0), height: at(parts, 1) }
})
const themes = (process.env.POUTINE_UX_AUDIT_THEMES ?? 'light,dark').split(',') as Array<'light' | 'dark'>

type SurfaceResult = {
  surface: string
  size: string
  theme: string
  screenshot: string
  findings: LayoutFinding[]
  consoleErrors: string[]
  nativeDialogs: string[]
  errorBoundary: boolean
  openError?: string
}

const log = auditLog<SurfaceResult>('surfaces')

/** Findings that are the same issue across sizes/themes collapse to one line. */
function findingKey(finding: LayoutFinding) {
  return `${finding.kind}|${finding.name}|${finding.other?.name ?? ''}|${finding.detail.replace(/[\d.]+/gu, '#')}`
}

function writeSummary() {
  const results = log.read()
  writeFileSync(join(auditPhaseDir, 'findings.json'), `${JSON.stringify(results, null, 2)}\n`)
  const lines = [`# Usability audit — ${auditPhase}`, '', `${results.length} surface states; sizes ${sizes.map((size) => size.label).join(', ')}; themes ${themes.join(', ')}.`, '']
  const bySurface = new Map<string, SurfaceResult[]>()
  for (const result of results) pushToMapList(bySurface, result.surface, result)
  for (const [surface, states] of bySurface) {
    const unique = new Map<string, { finding: LayoutFinding; where: string[] }>()
    for (const state of states) {
      for (const finding of state.findings) {
        const key = findingKey(finding)
        const entry = unique.get(key) ?? { finding, where: [] }
        entry.where.push(`${state.size}-${state.theme}`)
        unique.set(key, entry)
      }
    }
    const errors = [...new Set(states.flatMap((state) => state.consoleErrors))]
    const dialogs = [...new Set(states.flatMap((state) => state.nativeDialogs ?? []))]
    const openErrors = [...new Set(states.map((state) => state.openError).filter(Boolean))]
    const boundary = states.some((state) => state.errorBoundary)
    lines.push(`## ${surface} — ${unique.size} finding(s)${boundary ? ' — ERROR BOUNDARY' : ''}`)
    for (const openError of openErrors) lines.push(`- OPEN FAILED: ${openError}`)
    for (const error of errors) lines.push(`- console: ${error}`)
    for (const dialog of dialogs) lines.push(`- native dialog (cancelled): ${dialog}`)
    for (const { finding, where } of unique.values()) lines.push(`- ${formatLayoutFindings([finding])} (${where.join(', ')})`)
    lines.push('')
  }
  writeFileSync(join(auditPhaseDir, 'summary.md'), `${lines.join('\n')}\n`)
}

let app: PoutineApp | null = null
let consoleErrors: string[] = []

async function ensureApp() {
  if (app) return app
  app = await launchPoutine({ vault: 'seeded' })
  const { page } = app
  page.setDefaultTimeout(auditStepTimeoutMs)
  page.on('console', (message) => {
    // The hermetic profile points Ollama at port 9, which Chromium refuses (ERR_UNSAFE_PORT).
    if (message.type() === 'error' && !message.text().includes('ERR_UNSAFE_PORT')) consoleErrors.push(message.text().slice(0, 400))
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message.slice(0, 400)}`))
  // An <input type=file> chooser would be a native panel: listening intercepts it (none is shown).
  page.on('filechooser', () => {})
  await page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  return app
}

// Launched in beforeAll (not inside a test): the e2e fixture reaps any app a test itself
// launched and left running. After a failed/timed-out test Playwright starts a fresh worker,
// which launches a fresh app here.
test.beforeAll(async () => {
  test.setTimeout(90_000)
  if (!auditOnly || auditSurfaces.some((surface) => auditOnly!.test(surface.id)) || auditOnly.test('settings-sections')) await ensureApp()
})

test.afterAll(async () => {
  writeSummary()
  if (!app) return
  const closing = app
  app = null
  await closing.page.emulateMedia({ colorScheme: null }).catch(() => {})
  await closing.close()
  expect(realProfileWrites(closing)).toEqual([])
  removeTempRoot(closing)
})

for (const surface of auditSurfaces) {
  test(`surface: ${surface.id}`, async () => {
    test.skip(Boolean(auditOnly && !auditOnly.test(surface.id)), 'not selected')
    test.skip(log.done(surface.id), 'already logged (resume)')
    test.setTimeout(4 * 60_000)
    const { page, nativeDialogs } = await ensureApp()
    const results: SurfaceResult[] = []
    try {
      for (const size of sizes) {
        await page.setViewportSize({ width: size.width, height: size.height })
        let opened = true
        let openError: string | undefined
        consoleErrors = []
        const dialogsBefore = nativeDialogs().length
        try {
          await resetWorkspace(page)
          await surface.open(page)
          // No hover layer from wherever the last click left the pointer.
          await page.mouse.move(1, 1)
          await page.waitForTimeout(600)
        } catch (error) {
          opened = false
          openError = error instanceof Error ? error.message.split('\n')[0] : String(error)
        }
        for (const theme of themes) {
          await page.emulateMedia({ colorScheme: theme })
          await page.waitForTimeout(250)
          const dir = join(auditPhaseDir, `${size.label}-${theme}`)
          mkdirSync(dir, { recursive: true })
          const screenshot = join(dir, `${surface.id}.png`)
          await page.screenshot({ path: screenshot, timeout: 15_000 })
          if (process.env.POUTINE_UX_AUDIT_ARIA === '1' && theme === themes[0]) {
            writeFileSync(join(dir, `${surface.id}.aria.txt`), await page.locator('body').ariaSnapshot().catch(() => ''))
          }
          const findings = opened ? await lintLayout(page, { scope: surface.scope }).catch((error: unknown) => [{
            kind: 'a11y' as const, selector: '', name: '', detail: `lint failed: ${error instanceof Error ? error.message : String(error)}`,
          }]) : []
          const errorBoundary = await page.getByText('Something went wrong').count() > 0
          const dialogs = nativeDialogs().slice(dialogsBefore).map((dialog) => `${dialog.kind}: ${dialog.title ?? dialog.message ?? ''}`)
          results.push({ surface: surface.id, size: size.label, theme, screenshot, findings, consoleErrors: [...consoleErrors], nativeDialogs: dialogs, errorBoundary, openError })
        }
      }
    } catch (error) {
      results.push({ surface: surface.id, size: '', theme: '', screenshot: '', findings: [], consoleErrors: [...consoleErrors], nativeDialogs: [], errorBoundary: false, openError: `audit step failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` })
    } finally {
      log.append(results)
    }
    // The resume skip reads this record, so the check fails when the audit did not write it.
    expect(log.done(surface.id)).toBe(true)
  })
}

test('settings sections', async () => {
  test.skip(Boolean(auditOnly && !auditOnly.test('settings-sections')), 'not selected')
  test.skip(log.done('settings-sections'), 'already logged (resume)')
  test.setTimeout(6 * 60_000)
  const { page } = await ensureApp()
  const dir = join(auditPhaseDir, 'settings-sections')
  mkdirSync(dir, { recursive: true })
  const lines: string[] = [`# Settings sections — ${auditPhase}`, '']
  try {
    await page.setViewportSize({ width: 1024, height: 700 })
    await resetWorkspace(page)
    const settings = page.locator('div.sidebar').getByRole('button', { name: 'Settings', exact: true })
    await settings.scrollIntoViewIfNeeded()
    // force: before the sidebar fix the sticky footer covered Settings.
    await settings.click({ force: true })
    await page.waitForTimeout(1500)
    const count = await page.evaluate(() => {
      const panel = [...document.querySelectorAll('section.workspace-panel-card')].pop()
      const sections = [...(panel?.querySelectorAll('.settings-section') ?? [])].filter((section) => !section.parentElement?.closest('.settings-section'))
      sections.forEach((section, index) => section.setAttribute('data-ux-audit-section', String(index)))
      return sections.length
    })
    for (let index = 0; index < count; index += 1) {
      const section = page.locator(`[data-ux-audit-section="${index}"]`)
      const heading = ((await section.locator('h1, h2, h3, h4, strong').first().textContent({ timeout: 1000 }).catch(() => '')) ?? '').trim().slice(0, 40) || `section-${index}`
      const slug = `${String(index).padStart(2, '0')}-${heading.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`
      await section.scrollIntoViewIfNeeded().catch(() => {})
      await page.mouse.move(1, 1)
      for (const theme of themes) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(200)
        await page.screenshot({ path: join(dir, `${slug}-${theme}.png`), timeout: 15_000 })
        const findings = await lintLayout(page, { scope: `[data-ux-audit-section="${index}"]` }).catch(() => [])
        if (findings.length > 0) lines.push(`## ${slug} (${theme})`, formatLayoutFindings(findings), '')
      }
    }
  } finally {
    writeFileSync(join(auditPhaseDir, 'settings-sections.md'), `${lines.join('\n')}\n`)
    log.append([{ surface: 'settings-sections', size: '1024x700', theme: themes.join('+'), screenshot: dir, findings: [], consoleErrors: [], nativeDialogs: [], errorBoundary: false }])
  }
  // The resume skip above reads this record, so the check fails when the audit did not write it.
  expect(log.done('settings-sections')).toBe(true)
})
