// Opt-in functional crawl of the Mac app: on each surface, click every visible enabled
// control once (from a freshly opened surface), then record what happened — a menu,
// dialog or tab opened, the DOM changed, a vault file changed, an external hand-off, a
// native dialog (recorded and cancelled by the harness, never shown) — plus console
// errors, page errors and the workspace error boundary. Controls with no observable
// effect are listed for manual review. Destructive, microphone, notification, model
// download, network and window controls are skipped (listed as skipped).
// One test per surface, sharing one app; each surface is logged to <out>/<phase>/crawl.jsonl
// when done, so a failure/timeout records and moves on and a re-run resumes (./auditRun.ts).
// Writes crawl.jsonl and crawl.md. Env as surfaces.audit.ts, plus POUTINE_UX_CRAWL_MAX
// (max controls per surface, default 30).
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../electronTest'
import { launchPoutine, realProfileWrites, removeTempRoot, type PoutineApp } from '../electronHarness'
import { auditLog, auditOnly, auditPhase, auditPhaseDir, auditStepTimeoutMs } from './auditRun'
import { auditSurfaces, resetWorkspace } from './surfaces'

const maxPerSurface = Number(process.env.POUTINE_UX_CRAWL_MAX ?? 30)

/** Controls the crawl never clicks, and why. */
const skipRules: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /delete|remove|discard|clear|reset|restore|revert|unpair|forget|unmount|erase|wipe|archive/iu, reason: 'destructive (changes the seeded data later surfaces use)' },
  { pattern: /download|install|pull|update model|load model|warm/iu, reason: 'downloads or loads a model / extension' },
  { pattern: /record|dictat|microphone|listen|transcribe|start capture/iu, reason: 'microphone (OS permission prompt)' },
  { pattern: /notification/iu, reason: 'OS notification permission prompt' },
  { pattern: /restart|quit|new window|close window|reload index/iu, reason: 'restarts or opens app windows' },
  { pattern: /\bcopy\b/iu, reason: 'writes the system clipboard (the owner\'s, not a test one)' },
  { pattern: /^close tab |^close tabs$|hide left sidebar|show left sidebar|switch to (advanced|basic) mode/iu, reason: 'workspace chrome (covered by the surface audit)' },
  { pattern: /send|run agent|run now|sync now|pair|connect|sign in|test connection|test mapping|repair identity|find devices/iu, reason: 'network / model / sync call (exercised by targeted e2e specs)' },
]

type CrawlEntry = {
  surface: string
  control: string
  role: string
  outcome: 'effect' | 'no-visible-effect' | 'skipped' | 'error' | 'not-found'
  effects: string[]
  consoleErrors: string[]
  note?: string
}

type Snapshot = { html: number; dialogs: number; menus: number; tabs: number; files: Map<string, number>; externals: number; nativeDialogs: number }

const log = auditLog<CrawlEntry>('crawl')

function vaultFiles(dir: string): Map<string, number> {
  const files = new Map<string, number>()
  const visit = (current: string) => {
    for (const name of readdirSync(current)) {
      if (name === '.git' || name === '.poutine') continue
      const path = join(current, name)
      const stat = statSync(path)
      if (stat.isDirectory()) visit(path)
      else files.set(relative(dir, path), stat.mtimeMs)
    }
  }
  visit(dir)
  return files
}

async function snapshot(page: Page, app: PoutineApp): Promise<Snapshot> {
  return {
    html: await page.evaluate(() => {
      const text = (document.querySelector('.app-shell') ?? document.body).innerHTML
      let hash = 0
      for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) | 0
      return hash
    }),
    dialogs: await page.locator('[role="dialog"], [aria-modal="true"]').count(),
    menus: await page.locator('[role="menu"], [role="listbox"]').count(),
    tabs: await page.locator('[role="tab"]').count(),
    files: vaultFiles(app.vaultPath!),
    externals: app.externalOpens().length,
    nativeDialogs: app.nativeDialogs().length,
  }
}

function diff(before: Snapshot, after: Snapshot, app: PoutineApp): string[] {
  const effects: string[] = []
  if (after.dialogs > before.dialogs) effects.push('dialog opened')
  if (after.menus > before.menus) effects.push('menu/listbox opened')
  if (after.tabs !== before.tabs) effects.push(`tabs ${before.tabs}→${after.tabs}`)
  if (after.externals > before.externals) effects.push(`external hand-off: ${app.externalOpens().slice(before.externals).map((entry) => entry.target).join(', ')}`)
  if (after.nativeDialogs > before.nativeDialogs) effects.push(`native dialog (cancelled): ${app.nativeDialogs().slice(before.nativeDialogs).map((entry) => `${entry.kind} ${entry.title ?? entry.message ?? ''}`).join(', ')}`)
  const changed = [...after.files].filter(([path, mtime]) => before.files.get(path) !== mtime).map(([path]) => path)
  const removed = [...before.files.keys()].filter((path) => !after.files.has(path))
  if (changed.length > 0) effects.push(`vault files changed: ${changed.slice(0, 4).join(', ')}`)
  if (removed.length > 0) effects.push(`vault files removed: ${removed.slice(0, 4).join(', ')}`)
  if (effects.length === 0 && after.html !== before.html) effects.push('DOM changed')
  return effects
}

/** Tag the surface's candidate controls with data-crawl-index, return their names. */
async function tagControls(page: Page) {
  return await page.evaluate(() => {
    const root = Array.from(document.querySelectorAll('[aria-modal="true"], [role="dialog"], [role="menu"]')).pop()
      ?? document.querySelector('[aria-label="Workspace tabs"]')
      ?? document.body
    const controls = Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], a[href], summary, select, input[type="checkbox"]'))
      .filter((element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return false
        if ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true') return false
        return element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true
      })
    return controls.map((element, index) => {
      element.setAttribute('data-crawl-index', String(index))
      const name = (element.getAttribute('aria-label') || element.innerText || element.getAttribute('title') || element.getAttribute('data-tooltip') || '').replace(/\s+/gu, ' ').trim().slice(0, 70)
      return { index, name, role: element.getAttribute('role') ?? element.tagName.toLowerCase() }
    })
  })
}

function writeReport() {
  const entries = log.read()
  const count = (outcome: CrawlEntry['outcome']) => entries.filter((entry) => entry.outcome === outcome).length
  const lines = [
    `# Functional crawl — ${auditPhase}`, '',
    `${entries.length} controls: ${count('effect')} with an effect, ${count('no-visible-effect')} with no visible effect, ${count('error')} errors, ${count('not-found')} not found on reopen, ${count('skipped')} skipped.`, '',
    '## Errors', ...entries.filter((entry) => entry.outcome === 'error').map((entry) => `- ${entry.surface} › ${entry.control}: ${entry.note ?? ''} ${entry.effects.join('; ')} ${entry.consoleErrors.join(' / ')}`), '',
    '## Console errors on an otherwise working click', ...entries.filter((entry) => entry.outcome === 'effect' && entry.consoleErrors.length > 0).map((entry) => `- ${entry.surface} › ${entry.control}: ${entry.consoleErrors.join(' / ')}`), '',
    '## Native dialogs requested (cancelled by the harness)', ...entries.filter((entry) => entry.effects.some((effect) => effect.startsWith('native dialog'))).map((entry) => `- ${entry.surface} › ${entry.control}: ${entry.effects.join('; ')}`), '',
    '## No visible effect (review by hand)', ...entries.filter((entry) => entry.outcome === 'no-visible-effect').map((entry) => `- ${entry.surface} › ${entry.control} (${entry.role})`), '',
    '## Not found on reopen', ...entries.filter((entry) => entry.outcome === 'not-found').map((entry) => `- ${entry.surface} › ${entry.control}`), '',
    '## Effects', ...entries.filter((entry) => entry.outcome === 'effect').map((entry) => `- ${entry.surface} › ${entry.control}: ${entry.effects.join('; ')}`), '',
    '## Skipped', ...entries.filter((entry) => entry.outcome === 'skipped').map((entry) => `- ${entry.surface} › ${entry.control}: ${entry.note}`), '',
  ]
  writeFileSync(join(auditPhaseDir, 'crawl.md'), `${lines.join('\n')}\n`)
}

let app: PoutineApp | null = null
let consoleErrors: string[] = []

// Launched in beforeAll (a test's own launch would be reaped at its end); a failed or
// timed-out surface gets a fresh worker, which launches a fresh app here.
test.beforeAll(async () => {
  test.setTimeout(90_000)
  app = await launchPoutine({ vault: 'seeded' })
  const { page } = app
  page.setDefaultTimeout(auditStepTimeoutMs)
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('ERR_UNSAFE_PORT')) consoleErrors.push(message.text().slice(0, 300))
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message.slice(0, 300)}`))
  // An <input type=file> chooser is a native panel too: intercept it (no panel is shown).
  page.on('filechooser', () => { consoleErrors.push('file chooser requested (intercepted)') })
  // window.confirm/alert would block the page: dismiss and note it.
  page.on('dialog', (dialog) => { consoleErrors.push(`js-dialog: ${dialog.message().slice(0, 120)}`); void dialog.dismiss().catch(() => {}) })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Close Tabs', exact: true }).waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1500)
})

test.afterAll(async () => {
  writeReport()
  if (!app) return
  const closing = app
  app = null
  await closing.close()
  expect(realProfileWrites(closing)).toEqual([])
  removeTempRoot(closing)
})

for (const surface of auditSurfaces.filter((candidate) => !candidate.id.startsWith('advanced-'))) {
  test(`crawl: ${surface.id}`, async () => {
    test.skip(Boolean(auditOnly && !auditOnly.test(surface.id)), 'not selected')
    test.skip(log.done(surface.id), 'already logged (resume)')
    test.setTimeout(6 * 60_000)
    const current = app!
    const { page } = current
    const entries: CrawlEntry[] = []
    try {
      await resetWorkspace(page)
      try {
        await surface.open(page)
      } catch (error) {
        entries.push({ surface: surface.id, control: '(open)', role: '', outcome: 'error', effects: [], consoleErrors: [], note: error instanceof Error ? error.message.split('\n')[0] : String(error) })
        return
      }
      await page.waitForTimeout(500)
      const controls = (await tagControls(page)).slice(0, maxPerSurface)
      for (const control of controls) {
        const skip = skipRules.find((rule) => rule.pattern.test(control.name))
        if (skip || !control.name) {
          entries.push({ surface: surface.id, control: control.name || '(unnamed)', role: control.role, outcome: 'skipped', effects: [], consoleErrors: [], note: skip?.reason ?? 'no accessible name' })
          continue
        }
        try {
          await resetWorkspace(page)
          await surface.open(page)
          await page.waitForTimeout(400)
        } catch {
          entries.push({ surface: surface.id, control: control.name, role: control.role, outcome: 'error', effects: [], consoleErrors: [], note: 'surface did not reopen' })
          break
        }
        const now = await tagControls(page)
        const match = now.find((candidate) => candidate.index === control.index && candidate.name === control.name)
          ?? now.find((candidate) => candidate.name === control.name)
        if (!match) {
          entries.push({ surface: surface.id, control: control.name, role: control.role, outcome: 'not-found', effects: [], consoleErrors: [] })
          continue
        }
        consoleErrors = []
        const before = await snapshot(page, current)
        let note: string | undefined
        try {
          const target = page.locator(`[data-crawl-index="${match.index}"]`)
          if (match.role === 'select') {
            const options = await target.locator('option').allTextContents()
            if (options.length > 1) await target.selectOption({ index: 1 }, { timeout: 3000 })
          } else {
            await target.click({ timeout: 3000 })
          }
          await page.waitForTimeout(700)
        } catch (error) {
          note = `click failed: ${(error instanceof Error ? error.message : String(error)).split('\n').slice(0, 6).join(' | ').slice(0, 300)}`
        }
        const after = await snapshot(page, current)
        const effects = diff(before, after, current)
        const boundary = await page.getByText('Something went wrong').count() > 0
        if (boundary) effects.push('ERROR BOUNDARY')
        const errors = consoleErrors.filter((error) => !error.startsWith('file chooser'))
        if (consoleErrors.some((error) => error.startsWith('file chooser'))) effects.push('file chooser (intercepted)')
        entries.push({
          surface: surface.id,
          control: control.name,
          role: control.role,
          outcome: note || boundary || errors.some((error) => error.startsWith('pageerror')) ? 'error' : effects.length > 0 ? 'effect' : 'no-visible-effect',
          effects,
          consoleErrors: errors,
          note,
        })
      }
    } finally {
      if (entries.length === 0) entries.push({ surface: surface.id, control: '(none)', role: '', outcome: 'skipped', effects: [], consoleErrors: [], note: 'no controls' })
      log.append(entries)
    }
    // The resume skip reads this record, so the check fails when the audit did not write it.
    expect(log.done(surface.id)).toBe(true)
  })
}
