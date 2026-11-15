import type { Page } from '@playwright/test'
import { seededRandom } from '../../src/domain/seededRandom'
import { at } from '../../src/test/at';

/**
 * Agent QA: a seeded, reproducible random walk over the app's UI with invariant checks
 * after every step (docs/testing-strategy.md, "Random UI walks").
 *
 * Each step picks one action with a seeded PRNG — press a random enabled, visible,
 * hit-testable control (button, tab, menu row, list row, checkbox, select), type random
 * text into a random field, go back / close (Escape), scroll a scroller, or a platform
 * action (a desktop keyboard shortcut, the iPhone's native nav-bar buttons) — then checks:
 *   - the app's invariant monitors (src/app/devInvariants.ts) recorded nothing new;
 *   - no workspace error boundary and no blank screen;
 *   - no console error, page error or unhandled rejection (minus the platform's known noise);
 *   - the platform's layout lint is clean on the current screen.
 * A failure throws a `WalkFailure` whose message holds the seed, the step trace and the
 * replay command, so the exact walk can be re-run (`POUTINE_WALK_SEED=<seed>`) and turned
 * into a deterministic regression test.
 *
 * Candidates are collected in DOM order and chosen by index, so a walk replays exactly as
 * long as the app renders the same controls for the same inputs.
 */

export type WalkConfig = { seeds: number[]; steps: number; nightly: boolean }

/**
 * Seeds and step count for a walk spec. Quick mode (the default, part of the e2e gates)
 * uses `quickSeeds`; `POUTINE_WALK_NIGHTLY=1` walks `POUTINE_WALK_SEEDS` (a count, default
 * 25, or a comma list) seeds from `nightlyBase`; `POUTINE_WALK_SEED=<n>` replays one seed.
 * `POUTINE_WALK_STEPS` overrides the steps per walk.
 */
export function walkConfig(defaults: { quickSeeds: number[]; quickSteps: number; nightlySteps: number; nightlyBase: number }, env: NodeJS.ProcessEnv = process.env): WalkConfig {
  const nightly = env.POUTINE_WALK_NIGHTLY === '1'
  const replay = env.POUTINE_WALK_SEED ? env.POUTINE_WALK_SEED.split(',').map((value) => Number(value.trim())).filter(Number.isFinite) : null
  const stepsOverride = Number(env.POUTINE_WALK_STEPS)
  const steps = Number.isFinite(stepsOverride) && stepsOverride > 0 ? stepsOverride : nightly ? defaults.nightlySteps : defaults.quickSteps
  if (replay && replay.length > 0) return { seeds: replay, steps, nightly }
  if (!nightly) return { seeds: defaults.quickSeeds, steps, nightly }
  const raw = env.POUTINE_WALK_SEEDS ?? '25'
  const seeds = raw.includes(',')
    ? raw.split(',').map((value) => Number(value.trim())).filter(Number.isFinite)
    : Array.from({ length: Math.max(1, Number(raw) || 25) }, (_, index) => defaults.nightlyBase + index)
  return { seeds, steps, nightly }
}

/** Controls a walk never presses, and why (matched against the accessible name). */
const walkSkipRules: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /delete|remove|discard|clear|reset|restore|revert|unpair|forget|unmount|erase|wipe|archive|leave team|sign out|log out/iu, reason: 'destructive (a walk explores; the targeted e2e specs cover destructive flows with their confirmations)' },
  { pattern: /download|install|pull|update model|load model|warm|benchmark/iu, reason: 'downloads or loads a model / extension' },
  { pattern: /record|dictat|microphone|listen|transcribe|start capture|scan|camera|photo/iu, reason: 'microphone / camera (OS permission prompt)' },
  { pattern: /notification/iu, reason: 'OS notification permission prompt' },
  { pattern: /restart|quit|new window|close window|reload index|reindex|rebuild/iu, reason: 'restarts, reindexes or opens app windows' },
  { pattern: /attach|upload|import|choose file|add file|add image/iu, reason: 'opens a file chooser (intercepted, never shown; nothing to pick)' },
  { pattern: /\bcopy\b|clipboard|paste/iu, reason: 'reads/writes the system clipboard (the owner\'s, not a test one)' },
  { pattern: /send|run agent|run now|sync now|pair|connect|sign in|test connection|test mapping|repair identity|find devices|share|export|publish|invite/iu, reason: 'network / model / sync / share-sheet call (exercised by targeted specs)' },
  { pattern: /switch to (advanced|basic) mode|theme|appearance|text size|font size|dark mode|light mode|density|lock/iu, reason: 'global appearance/mode setting (keeps the end-of-walk screenshots comparable)' },
  { pattern: /open or create vault|choose vault|new vault|create vault|switch vault|add vault|mount/iu, reason: 'vault switching (native folder panel; covered by the vault specs)' },
]

function skipReason(name: string): string | null {
  return walkSkipRules.find((rule) => rule.pattern.test(name))?.reason ?? null
}

/** Random text for fields: plain words, Markdown, links, unicode, long and odd input. */
const walkTexts = [
  'Walk note',
  'Buy seeds for the garden',
  '- [ ] a walked checkbox',
  '# Heading from a walk',
  '[[Product launch]]',
  '#walk-tag',
  '@Alex',
  'Ünïcødé ✓ 日本語 😀',
  'x'.repeat(240),
  '<b>not html</b> & "quotes" \'single\'',
  '2026-02-30',
  '-1',
  '0',
  '   ',
  '/',
  'https://example.invalid/path?q=1',
  'line one\nline two',
]

type WalkCandidate = { id: number; kind: 'click' | 'field' | 'select' | 'scroll'; role: string; name: string; inModal: boolean }

type WalkStep = { step: number; action: string; target?: string; note?: string }

type WalkProblem = { check: 'invariant' | 'error-boundary' | 'blank-screen' | 'console' | 'layout' | 'action'; detail: string }

class WalkFailure extends Error {
  readonly seed: number
  readonly trace: WalkStep[]
  readonly problems: WalkProblem[]

  constructor(seed: number, trace: WalkStep[], problems: WalkProblem[], replay: string) {
    super([
      `Random UI walk failed — seed ${seed}, step ${trace.length}.`,
      ...problems.map((problem) => `  [${problem.check}] ${problem.detail}`),
      'Step trace:',
      ...trace.map((entry) => `  ${String(entry.step).padStart(3)} ${entry.action}${entry.target ? ` ${entry.target}` : ''}${entry.note ? ` (${entry.note})` : ''}`),
      `Replay: ${replay}`,
    ].join('\n'))
    this.name = 'WalkFailure'
    this.seed = seed
    this.trace = trace
    this.problems = problems
  }
}

/** A platform-specific action offered beside the DOM candidates (keyboard shortcut, native nav bar). */
export type PlatformAction = { label: string; run: (page: Page) => Promise<void> }

export type WalkPlatform = {
  name: string
  /** Tap (touch) or click (mouse) controls. */
  input: 'mouse' | 'touch'
  /** Extra actions for this step (shortcuts, native nav-bar taps). */
  platformActions: (page: Page) => Promise<PlatformAction[]>
  /** "Go back": Escape, the native close button, … */
  back: (page: Page) => Promise<string>
  /** Layout lint of the current screen, formatted one issue per line. */
  lint: (page: Page) => Promise<string[]>
  /** Console messages that are expected noise on this platform (e.g. the unreachable Ollama port). */
  consoleNoise: RegExp[]
  /** Replay command for a seed. */
  replay: (seed: number, steps: number) => string
}

// Runs in the page: tags the current candidates with data-walk-id and describes them.
function collectCandidatesInPage(): WalkCandidate[] {
  for (const element of Array.from(document.querySelectorAll('[data-walk-id]'))) element.removeAttribute('data-walk-id')
  const vw = window.innerWidth
  const vh = window.innerHeight
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= vh || rect.left >= vw) return false
    if (element.closest('[inert], [aria-hidden="true"], [hidden]')) return false
    return (element as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true
  }
  const hitTestable = (element: Element) => {
    const rect = element.getBoundingClientRect()
    const x = Math.min(Math.max(rect.left + rect.width / 2, 1), vw - 1)
    const y = Math.min(Math.max(rect.top + rect.height / 2, 1), vh - 1)
    const hit = document.elementFromPoint(x, y)
    if (!hit) return false
    if (hit === element || element.contains(hit) || hit.contains(element)) return true
    const label = hit.closest('label')
    return Boolean(label && (label.control === element || label.contains(element)))
  }
  const enabled = (element: Element) => !(element as HTMLButtonElement).disabled
    && element.getAttribute('aria-disabled') !== 'true'
    && !element.closest('fieldset:disabled')
  const nameOf = (element: Element) => {
    const labels = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
      ? Array.from(element.labels ?? []).map((label) => label.innerText).join(' ')
      : ''
    const labelledBy = element.getAttribute('aria-labelledby')
    const fromLabelledBy = labelledBy ? labelledBy.split(/\s+/u).map((id) => document.getElementById(id)?.innerText ?? '').join(' ') : ''
    return (element.getAttribute('aria-label') || fromLabelledBy || labels || (element as HTMLElement).innerText
      || element.getAttribute('title') || element.getAttribute('placeholder') || element.getAttribute('data-tooltip') || '')
      .replace(/\s+/gu, ' ').trim().slice(0, 80)
  }
  // With a modal dialog or a menu open, only its controls take input (a click outside
  // would just dismiss it, which the "back" action covers).
  const modal = Array.from(document.querySelectorAll('[aria-modal="true"], [role="menu"], dialog[open]')).filter(visible).pop() ?? null
  const root: Element = modal ?? document.body
  const clickSelector = [
    'button', '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
    '[role="option"]', '[role="checkbox"]', '[role="switch"]', '[role="radio"]', '[role="treeitem"]', '[role="link"]', 'a[href]', 'summary',
    'input[type="checkbox"]', 'input[type="radio"]',
  ].join(', ')
  const fieldSelector = [
    'input:not([type])', 'input[type="text"]', 'input[type="search"]', 'input[type="email"]', 'input[type="url"]', 'input[type="tel"]',
    'input[type="number"]', 'textarea', '[contenteditable="true"]', '[contenteditable=""]', '[role="textbox"]', '[role="combobox"]:not(button)',
  ].join(', ')
  const out: WalkCandidate[] = []
  const seen = new Set<Element>()
  const add = (element: Element, kind: WalkCandidate['kind']) => {
    if (seen.has(element)) return
    seen.add(element)
    element.setAttribute('data-walk-id', String(out.length))
    out.push({ id: out.length, kind, role: element.getAttribute('role') ?? element.tagName.toLowerCase(), name: nameOf(element), inModal: Boolean(modal) })
  }
  for (const element of Array.from(root.querySelectorAll(`${fieldSelector}, select, ${clickSelector}`))) {
    if (!visible(element) || !enabled(element)) continue
    // External links would navigate the web view away (mobile) or hand off to the OS.
    if (element instanceof HTMLAnchorElement && (element.target === '_blank' || /^(https?:|mailto:|tel:)/u.test(element.getAttribute('href') ?? ''))) continue
    if (element instanceof HTMLInputElement && ['file', 'password', 'hidden', 'range', 'color', 'date', 'time', 'datetime-local'].includes(element.type)) continue
    const isField = element.matches(fieldSelector) && !(element instanceof HTMLInputElement && element.readOnly)
    // A contenteditable inside another field counts once (the outer editable).
    if (isField && element.parentElement?.closest('[contenteditable="true"], [contenteditable=""]')) continue
    if (!isField && !hitTestable(element)) continue
    add(element, isField ? 'field' : element instanceof HTMLSelectElement ? 'select' : 'click')
  }
  // Scrollers (a flick through a list or panel).
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (out.length > 400) break
    const style = getComputedStyle(element)
    if (!/(auto|scroll)/u.test(style.overflowY)) continue
    if (element.scrollHeight <= element.clientHeight + 40 || !visible(element)) continue
    add(element, 'scroll')
  }
  return out
}

type PageCheck = { violations: Array<{ invariant: string; message: string }>; boundaries: string[]; blank: string | null; stuckLoader: boolean }

// Runs in the page: what the per-step checks read from the DOM and the invariant monitors.
function readPageStateInPage(knownViolations: number): PageCheck {
  const recorded = (window as unknown as { __poutineInvariantViolations?: Array<{ invariant: string; message: string }> }).__poutineInvariantViolations ?? []
  const boundaries = Array.from(document.querySelectorAll('.workspace-error-boundary')).map((element) => (element as HTMLElement).innerText.replace(/\s+/gu, ' ').trim().slice(0, 200))
  const shell = document.querySelector('.app-shell')
  let blank: string | null = null
  if (!shell) blank = 'no .app-shell in the document'
  else {
    const rect = shell.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) blank = `.app-shell is ${Math.round(rect.width)}×${Math.round(rect.height)}`
    else if ((shell as HTMLElement).innerText.trim().length < 2 && shell.querySelectorAll('button, input, textarea, canvas, svg, img').length === 0) blank = 'the app shell renders no text and no controls'
  }
  const stuckLoader = Array.from(document.querySelectorAll('.workspace-tab-panel:not([hidden]) .lazy-panel-placeholder')).some((element) => element.getBoundingClientRect().width > 0)
  return { violations: recorded.slice(knownViolations).map((violation) => ({ invariant: violation.invariant, message: violation.message })), boundaries, blank, stuckLoader }
}

async function settle(page: Page) {
  await page.waitForTimeout(250)
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'
    || animation.effect?.getTiming().iterations === Infinity), undefined, { timeout: 4_000 }).catch(() => {})
}

export type WalkResult = { seed: number; trace: WalkStep[]; screens: Set<string>; surveyed: Array<{ step: number; problems: WalkProblem[] }> }

/** Samples at most `limit` items (seeded), keeping DOM order. */
function describe(candidate: WalkCandidate) {
  return `${candidate.role} "${candidate.name || '(unnamed)'}"`
}

/**
 * Walks `steps` random steps from the page's current state. Throws a WalkFailure on the
 * first step that breaks a check. `consoleErrors` must be the array the caller's
 * console/pageerror listeners push into (it is drained per step).
 */
export async function randomWalk(page: Page, options: { seed: number; steps: number; platform: WalkPlatform; consoleErrors: string[]; log?: (line: string) => void; survey?: boolean; onSurveyProblem?: (step: number) => Promise<void> }): Promise<WalkResult> {
  const { seed, steps, platform, consoleErrors } = options
  const rng = seededRandom(seed)
  const trace: WalkStep[] = []
  const screens = new Set<string>()
  // Survey mode (POUTINE_WALK_SURVEY=1, for triage): record every failing step and walk on.
  const surveyed: WalkResult['surveyed'] = []
  const known = await page.evaluate(() => ((window as unknown as { __poutineInvariantViolations?: unknown[] }).__poutineInvariantViolations ?? []).length)
  let knownViolations = known
  const fail = (problems: WalkProblem[]): never => {
    throw new WalkFailure(seed, trace, problems, platform.replay(seed, steps))
  }
  // Errors from before the walk (boot) are not the walk's.
  consoleErrors.splice(0)
  for (let step = 1; step <= steps; step += 1) {
    const candidates = await page.evaluate(collectCandidatesInPage)
    const allowed = candidates.filter((candidate) => candidate.kind === 'scroll' || !skipReason(candidate.name))
    const clicks = allowed.filter((candidate) => candidate.kind === 'click' || candidate.kind === 'select')
    const fields = allowed.filter((candidate) => candidate.kind === 'field')
    const scrollers = allowed.filter((candidate) => candidate.kind === 'scroll')
    const extras = await platform.platformActions(page)
    // Weights: mostly press controls; type, go back, scroll and platform actions less often.
    const roll = rng.next()
    const entry: WalkStep = { step, action: '' }
    trace.push(entry)
    try {
      if (roll < 0.1 || (clicks.length === 0 && fields.length === 0 && extras.length === 0)) {
        entry.action = 'back'
        entry.target = await platform.back(page)
      } else if (roll < 0.25 && fields.length > 0) {
        const field = rng.pick(fields)
        const text = rng.pick(walkTexts)
        const submit = rng.chance(0.3)
        entry.action = 'type'
        entry.target = `${describe(field)} ← ${JSON.stringify(text.length > 40 ? `${text.slice(0, 20)}…(${text.length})` : text)}${submit ? ' + Enter' : ''}`
        const locator = page.locator(`[data-walk-id="${field.id}"]`)
        if (platform.input === 'touch') await locator.tap({ timeout: 3_000 })
        else await locator.click({ timeout: 3_000 })
        await page.keyboard.type(text, { delay: 0 })
        if (submit) await page.keyboard.press('Enter')
      } else if (roll < 0.33 && extras.length > 0) {
        const action = rng.pick(extras)
        entry.action = 'platform'
        entry.target = action.label
        await action.run(page)
      } else if (roll < 0.38 && scrollers.length > 0) {
        const scroller = rng.pick(scrollers)
        const fraction = rng.next()
        entry.action = 'scroll'
        entry.target = `${scroller.role} to ${Math.round(fraction * 100)}%`
        await page.locator(`[data-walk-id="${scroller.id}"]`).evaluate((element, to) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * to }, fraction)
      } else if (clicks.length > 0) {
        const control = rng.pick(clicks)
        entry.action = control.kind === 'select' ? 'select' : platform.input === 'touch' ? 'tap' : 'click'
        entry.target = describe(control)
        const locator = page.locator(`[data-walk-id="${control.id}"]`)
        if (control.kind === 'select') {
          const count = await locator.locator('option').count()
          if (count > 1) await locator.selectOption({ index: rng.int(0, count - 1) }, { timeout: 3_000 })
        } else if (platform.input === 'touch') {
          await locator.tap({ timeout: 3_000 })
        } else {
          await locator.click({ timeout: 3_000 })
        }
      } else {
        entry.action = 'back'
        entry.target = await platform.back(page)
      }
    } catch (error) {
      // A control that moved or went away between collection and the press is not a bug;
      // the step is recorded and the walk goes on.
      entry.note = `action did not complete: ${at((error instanceof Error ? error.message : String(error)).split('\n'), 0).slice(0, 160)}`
    }
    options.log?.(`${platform.name} seed ${seed} step ${step}: ${entry.action} ${entry.target ?? ''}${entry.note ? ` (${entry.note})` : ''}`)
    await settle(page)
    const problems: WalkProblem[] = []
    if (page.isClosed()) fail([{ check: 'blank-screen', detail: 'the page closed' }])
    let state = await page.evaluate(readPageStateInPage, knownViolations)
    if (state.stuckLoader) {
      // A lazily loaded panel gets a moment to arrive before it counts as stuck.
      await page.waitForTimeout(3_000)
      state = await page.evaluate(readPageStateInPage, knownViolations)
      if (state.stuckLoader) problems.push({ check: 'blank-screen', detail: 'a panel is still showing its loading placeholder 3 s after the step' })
    }
    for (const violation of state.violations) problems.push({ check: 'invariant', detail: `${violation.invariant}: ${violation.message}` })
    knownViolations += state.violations.length
    for (const boundary of state.boundaries) problems.push({ check: 'error-boundary', detail: boundary })
    if (state.blank) problems.push({ check: 'blank-screen', detail: state.blank })
    const errors = consoleErrors.splice(0).filter((message) => !platform.consoleNoise.some((noise) => noise.test(message)))
    for (const message of errors) problems.push({ check: 'console', detail: message.slice(0, 400) })
    if (problems.length === 0) {
      const findings = await platform.lint(page)
      for (const finding of findings) problems.push({ check: 'layout', detail: finding })
    }
    screens.add(await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>('.workspace-tab-panel[data-panel-id]:not([hidden])')?.dataset.panelId ?? 'none'
      const overlay = Array.from(document.querySelectorAll('[aria-modal="true"], [role="menu"]')).map((element) => element.getAttribute('aria-label') ?? element.getAttribute('role')).join('+')
      return `${panel.split(':')[0]}${overlay ? `|${overlay}` : ''}`
    }))
    if (problems.length > 0 && options.survey) {
      surveyed.push({ step, problems })
      await options.onSurveyProblem?.(step)
      options.log?.(`  PROBLEMS ${platform.name} seed ${seed} step ${step}:\n${problems.map((problem) => `    [${problem.check}] ${problem.detail}`).join('\n')}`)
    } else if (problems.length > 0) {
      fail(problems)
    }
  }
  return { seed, trace, screens, surveyed }
}

/**
 * A non-modal floating layer (a menu, listbox, popover or tooltip) legitimately covers the
 * controls under it, so while one is open the per-step lint checks only that layer, the way
 * the layout-lint e2e lints overlay surfaces. Tags the topmost one and returns its selector.
 */
export async function floatingLayerScope(page: Page): Promise<string | null> {
  const tagged = await page.evaluate(() => {
    for (const element of Array.from(document.querySelectorAll('[data-walk-lint-scope]'))) element.removeAttribute('data-walk-lint-scope')
    const layers = Array.from(document.querySelectorAll('[role="listbox"], [role="menu"], [role="tooltip"], [role="dialog"]:not([aria-modal="true"]), [popover], .app-tooltip, .motion-popover'))
      .filter((element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width < 2 || rect.height < 2) return false
        if (element.closest('[aria-hidden="true"], [hidden]')) return false
        const position = getComputedStyle(element).position
        // An inline listbox (a list that is always part of the page) is not floating.
        return position === 'fixed' || position === 'absolute' || element.matches('[popover]') || Boolean(element.closest('[style*="position: fixed"], [style*="position: absolute"]'))
      })
    // The layer painted on top: the last one whose centre hits itself.
    const top = layers.filter((element) => {
      const rect = element.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return Boolean(hit && element.contains(hit))
    }).pop() ?? layers.pop()
    if (!top) return false
    top.setAttribute('data-walk-lint-scope', '')
    return true
  })
  return tagged ? '[data-walk-lint-scope]' : null
}
