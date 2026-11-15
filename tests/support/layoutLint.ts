// Layout lint for a rendered page state (Playwright Page — the Electron app over CDP, or a
// browser page). One call checks what a screenshot reviewer would flag:
//   overlap     visible interactive elements whose boxes intersect and are not nested
//   hit-target  a visible, enabled target smaller than minTarget × minTarget CSS px
//   cramped     two boxed controls (border/background) closer than minGap px
//   truncated   text cut off by a non-scrolling box with no ellipsis and no tooltip
//   spill       text running out of its own box into its neighbours
//   offscreen   a control outside the viewport that no scroll container can bring back
//   clipped     a control cut off (more than half hidden) by a non-scrolling ancestor
//   occluded    a control whose centre is covered by an unrelated layer
//   page-scroll the document itself scrolls horizontally
//   a11y        axe-core violations (WCAG 2.x A/AA: names, labels, roles, contrast, …)
//
// Lint runs inside the topmost open modal dialog when there is one (the rest of the
// window is inert behind it), otherwise inside `scope` (default: the whole document).
// Pass `ignore` entries — each with a reason — for deliberate exceptions.
import type { Page } from '@playwright/test'
import { runAxe } from './axeRunner'

type LayoutFindingKind =
  | 'overlap' | 'hit-target' | 'cramped' | 'truncated' | 'spill' | 'offscreen' | 'clipped' | 'occluded' | 'page-scroll' | 'a11y'

type LayoutRect = { x: number; y: number; width: number; height: number }

export type LayoutFinding = {
  kind: LayoutFindingKind
  /** Short CSS path of the element (or axe target). */
  selector: string
  /** Accessible name / visible text of the element, trimmed. */
  name: string
  detail: string
  rect?: LayoutRect
  /** The second element for overlap / cramped / occluded. */
  other?: { selector: string; name: string; rect?: LayoutRect }
}

export type LayoutLintIgnore = {
  kind?: LayoutFindingKind
  /** Substring of the finding's selector (or the other element's). */
  selector?: string
  /** Matches the finding's name (or the other element's). */
  name?: string | RegExp
  /** Substring of the detail (e.g. an axe rule id). */
  detail?: string
  reason: string
}

export type LayoutLintOptions = {
  /** CSS selector of the region to lint (default: topmost open modal, else the document). */
  scope?: string
  minTarget?: number
  minGap?: number
  /** Run axe-core too (default true): every WCAG 2.0/2.1/2.2 A and AA rule (axeRunner.ts). */
  axe?: boolean
  ignore?: LayoutLintIgnore[]
}

type InPageOptions = { scope: string | null; minTarget: number; minGap: number }

// Everything below runs in the page: it must not reference anything outside itself.
function collectLayoutFindingsInPage(options: InPageOptions) {
  type Rect = { x: number; y: number; width: number; height: number }
  type Finding = {
    kind: string
    selector: string
    name: string
    detail: string
    rect?: Rect
    other?: { selector: string; name: string; rect?: Rect }
  }
  const findings: Finding[] = []
  const vw = window.innerWidth
  const vh = window.innerHeight
  const round = (rect: Rect): Rect => ({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) })
  const intersect = (a: Rect, b: Rect): Rect => {
    const x = Math.max(a.x, b.x)
    const y = Math.max(a.y, b.y)
    const right = Math.min(a.x + a.width, b.x + b.width)
    const bottom = Math.min(a.y + a.height, b.y + b.height)
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
  }
  const area = (rect: Rect) => rect.width * rect.height

  const cssPath = (element: Element) => {
    const parts: string[] = []
    let current: Element | null = element
    for (let depth = 0; current && current !== document.body && depth < 4; depth += 1) {
      let part = current.tagName.toLowerCase()
      if (current.id) part += `#${current.id}`
      const classes = Array.from(current.classList).filter((name) => !/^(is-|has-)/u.test(name)).slice(0, 2)
      if (classes.length > 0) part += `.${classes.join('.')}`
      const role = current.getAttribute('role')
      if (role) part += `[role=${role}]`
      parts.unshift(part)
      current = current.parentElement
    }
    return parts.join(' > ')
  }
  const accessibleName = (element: Element) => {
    const labelledBy = element.getAttribute('aria-labelledby')
    const fromLabelledBy = labelledBy
      ? labelledBy.split(/\s+/u).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      : ''
    const labels = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement
      ? Array.from(element.labels ?? []).map((label) => label.textContent ?? '').join(' ')
      : ''
    const raw = element.getAttribute('aria-label')
      || fromLabelledBy
      || labels
      || (element as HTMLElement).innerText
      || element.getAttribute('title')
      || element.getAttribute('placeholder')
      || element.getAttribute('data-tooltip')
      || ''
    return raw.replace(/\s+/gu, ' ').trim().slice(0, 60)
  }

  const modalRoots = Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]'))
    .filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
  const root: Element = (options.scope ? document.querySelector(options.scope) : null)
    ?? modalRoots[modalRoots.length - 1]
    ?? document.body

  const hiddenByStyle = (element: Element) => {
    if (element.closest('[aria-hidden="true"], [inert]')) return true
    const html = element as HTMLElement
    if (typeof html.checkVisibility === 'function' && !html.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return true
    return false
  }
  const isScrollContainer = (style: CSSStyleDeclaration, axis: 'x' | 'y') => {
    const value = axis === 'x' ? style.overflowX : style.overflowY
    return value === 'auto' || value === 'scroll'
  }
  const clipsOverflow = (style: CSSStyleDeclaration) => style.overflowX !== 'visible' || style.overflowY !== 'visible'
  const isFloating = (style: CSSStyleDeclaration) => style.position === 'fixed'

  // The part of an element's box actually visible: its rect cut by every clipping
  // ancestor and the viewport.
  const visibleRect = (element: Element): Rect => {
    let rect: Rect = element.getBoundingClientRect()
    let current = element.parentElement
    while (current && current !== document.documentElement) {
      const style = getComputedStyle(current)
      if (clipsOverflow(style)) rect = intersect(rect, current.getBoundingClientRect())
      if (style.position === 'fixed') break
      current = current.parentElement
    }
    return intersect(rect, { x: 0, y: 0, width: vw, height: vh })
  }

  const interactiveSelector = [
    'button', 'a[href]', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]', '[role="option"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    '[role="slider"]', '[role="combobox"]', '[contenteditable="true"]', '[contenteditable=""]',
  ].join(', ')
  type Target = { element: HTMLElement; rect: Rect; full: Rect; name: string; selector: string; disabled: boolean; boxed: boolean }
  const targets: Target[] = []
  for (const element of Array.from(root.querySelectorAll<HTMLElement>(interactiveSelector))) {
    if (hiddenByStyle(element)) continue
    // A toast's close X is a transient overlay that covers whatever is under it by design (d46861986); it is not page layout.
    if (element.closest('.error-notice[data-toast="true"]')) continue
    const full = element.getBoundingClientRect()
    if (full.width <= 0 || full.height <= 0) continue
    const style = getComputedStyle(element)
    if (style.pointerEvents === 'none') continue
    const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((side) => {
      const width = Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`))
      const color = style.getPropertyValue(`border-${side.toLowerCase()}-color`)
      return width > 0 && !/rgba\([^)]*,\s*0\)$/u.test(color) && color !== 'transparent'
    })
    const hasBackground = !/rgba\([^)]*,\s*0\)$/u.test(style.backgroundColor) && style.backgroundColor !== 'transparent'
    targets.push({
      element,
      full: { x: full.x, y: full.y, width: full.width, height: full.height },
      rect: visibleRect(element),
      name: accessibleName(element),
      selector: cssPath(element),
      disabled: (element as HTMLButtonElement).disabled === true || element.getAttribute('aria-disabled') === 'true',
      boxed: hasBorder || hasBackground,
    })
  }
  const onScreen = targets.filter((target) => target.rect.width > 0 && target.rect.height > 0)

  // overlap + cramped
  const sameGroup = (a: Element, b: Element) => {
    const group = a.closest('[role="tablist"], [role="radiogroup"], [role="menu"], [role="listbox"], [role="menubar"], [role="grid"], [role="tree"], .segmented-control, [data-layout-lint-group]')
    return Boolean(group && group.contains(b))
  }
  for (const [i, a] of onScreen.entries()) {
    for (const b of onScreen.slice(i + 1)) {
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue
      const overlap = intersect(a.rect, b.rect)
      if (overlap.width >= 2 && overlap.height >= 2) {
        findings.push({
          kind: 'overlap', selector: a.selector, name: a.name, rect: round(a.rect),
          detail: `intersects by ${Math.round(overlap.width)}×${Math.round(overlap.height)} px`,
          other: { selector: b.selector, name: b.name, rect: round(b.rect) },
        })
        continue
      }
      if (!a.boxed || !b.boxed || sameGroup(a.element, b.element)) continue
      const verticalShared = Math.min(a.rect.y + a.rect.height, b.rect.y + b.rect.height) - Math.max(a.rect.y, b.rect.y)
      const horizontalShared = Math.min(a.rect.x + a.rect.width, b.rect.x + b.rect.width) - Math.max(a.rect.x, b.rect.x)
      let gap = Number.POSITIVE_INFINITY
      if (verticalShared >= Math.min(a.rect.height, b.rect.height) * 0.5) {
        gap = a.rect.x < b.rect.x ? b.rect.x - (a.rect.x + a.rect.width) : a.rect.x - (b.rect.x + b.rect.width)
      } else if (horizontalShared >= Math.min(a.rect.width, b.rect.width) * 0.5) {
        gap = a.rect.y < b.rect.y ? b.rect.y - (a.rect.y + a.rect.height) : a.rect.y - (b.rect.y + b.rect.height)
      }
      if (gap > -2 && gap < options.minGap) {
        findings.push({
          kind: 'cramped', selector: a.selector, name: a.name, rect: round(a.rect),
          detail: `${Math.max(0, Math.round(gap * 10) / 10)} px from the next control (min ${options.minGap})`,
          other: { selector: b.selector, name: b.name, rect: round(b.rect) },
        })
      }
    }
  }

  // hit targets (WCAG 2.5.8 spacing exception: an undersized target passes when a
  // minTarget-wide square centred on it touches no other target)
  for (const target of onScreen) {
    if (target.disabled) continue
    const { width, height } = target.full
    if (width >= options.minTarget && height >= options.minTarget) continue
    // inline text links are exempt (WCAG 2.5.8 "inline")
    if (target.element instanceof HTMLAnchorElement && getComputedStyle(target.element).display === 'inline') continue
    const cx = target.full.x + width / 2
    const cy = target.full.y + height / 2
    const half = options.minTarget / 2
    const square = { x: cx - half, y: cy - half, width: options.minTarget, height: options.minTarget }
    const crowded = onScreen.some((other) => other !== target && !other.element.contains(target.element) && !target.element.contains(other.element) && area(intersect(square, other.rect)) > 0)
    if (!crowded) continue
    findings.push({
      kind: 'hit-target', selector: target.selector, name: target.name, rect: round(target.full),
      detail: `${Math.round(width)}×${Math.round(height)} px (min ${options.minTarget}×${options.minTarget}) and crowded`,
    })
  }

  // offscreen / clipped / occluded
  if (document.documentElement.scrollWidth > vw + 1) {
    findings.push({ kind: 'page-scroll', selector: 'html', name: '', detail: `document is ${document.documentElement.scrollWidth} px wide in a ${vw} px window` })
  }
  for (const target of targets) {
    const { full, element } = target
    const outside = full.x < -1 || full.y < -1 || full.x + full.width > vw + 1 || full.y + full.height > vh + 1
    let scrollable = false
    let clipper: Element | null = null
    let current = element.parentElement
    while (current && current !== document.documentElement) {
      const style = getComputedStyle(current)
      const box = current.getBoundingClientRect()
      const escapesX = full.x < box.x - 1 || full.x + full.width > box.x + box.width + 1
      const escapesY = full.y < box.y - 1 || full.y + full.height > box.y + box.height + 1
      if ((escapesX && isScrollContainer(style, 'x') && current.scrollWidth > current.clientWidth)
        || (escapesY && isScrollContainer(style, 'y') && current.scrollHeight > current.clientHeight)) {
        scrollable = true
        break
      }
      if (!clipper && clipsOverflow(style) && (escapesX || escapesY)) clipper = current
      if (isFloating(style)) break
      current = current.parentElement
    }
    if (scrollable) continue
    const visibleShare = area(target.rect) / Math.max(1, area(full))
    if (outside && visibleShare < 0.5) {
      findings.push({ kind: 'offscreen', selector: target.selector, name: target.name, rect: round(full), detail: `only ${Math.round(visibleShare * 100)}% inside the ${vw}×${vh} window and no scroll container reaches it` })
    } else if (clipper && visibleShare < 0.5) {
      findings.push({ kind: 'clipped', selector: target.selector, name: target.name, rect: round(full), detail: `only ${Math.round(visibleShare * 100)}% visible; cut by ${cssPath(clipper)}` })
    }
  }
  for (const target of onScreen) {
    if (target.rect.width < 4 || target.rect.height < 4) continue
    const cx = target.rect.x + target.rect.width / 2
    const cy = target.rect.y + target.rect.height / 2
    const hit = document.elementFromPoint(cx, cy)
    if (!hit || hit === target.element || target.element.contains(hit) || hit.contains(target.element)) continue
    if (hit.closest('[role="tooltip"], .app-tooltip')) continue
    // a label or wrapper that forwards to the control is fine
    if (hit instanceof HTMLLabelElement && hit.control === target.element) continue
    if (hit.closest('label')?.contains(target.element)) continue
    const coveringControl = hit.closest(interactiveSelector)
    if (coveringControl && coveringControl.contains(target.element)) continue
    findings.push({
      kind: 'occluded', selector: target.selector, name: target.name, rect: round(target.rect),
      detail: 'centre is covered by another element',
      other: { selector: cssPath(hit), name: accessibleName(hit) },
    })
  }

  // truncated / spilling text
  const tooltipped = (element: Element | null) => {
    for (let current = element, depth = 0; current && depth < 6; current = current.parentElement, depth += 1) {
      if (current.hasAttribute('title') || current.hasAttribute('data-tooltip') || current.hasAttribute('aria-description')) return true
      if (current.matches(interactiveSelector) && current.hasAttribute('aria-label')) return true
    }
    return false
  }
  const ellipsized = (element: Element | null) => {
    for (let current = element, depth = 0; current && depth < 4; current = current.parentElement, depth += 1) {
      const style = getComputedStyle(current)
      if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none' && style.webkitLineClamp !== '') return true
    }
    return false
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.textContent && node.textContent.trim().length > 1 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  })
  const seenTextOwners = new Set<Element>()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const owner = node.parentElement
    if (!owner || seenTextOwners.has(owner) || hiddenByStyle(owner)) continue
    if (owner.closest('script, style, textarea, [contenteditable="true"], .cm-editor, .monaco-editor, svg, canvas, code, pre')) continue
    seenTextOwners.add(owner)
    const range = document.createRange()
    range.selectNodeContents(node)
    const textRect = range.getBoundingClientRect()
    if (textRect.width <= 0 || textRect.height <= 0) continue
    // clipped by a non-scrolling overflow ancestor?
    let current: Element | null = owner
    while (current && current !== document.documentElement) {
      const style = getComputedStyle(current)
      if (clipsOverflow(style)) {
        const box = current.getBoundingClientRect()
        const scrollX = isScrollContainer(style, 'x')
        const scrollY = isScrollContainer(style, 'y')
        const cutX = !scrollX && (textRect.x < box.x - 1 || textRect.x + textRect.width > box.x + box.width + 1)
        const cutY = !scrollY && (textRect.y < box.y - 2 || textRect.y + textRect.height > box.y + box.height + 2)
        // visually-hidden text (sr-only: a 1×1 clipped box) is for screen readers only
        if (box.width <= 2 || box.height <= 2) break
        if ((cutX || cutY) && box.width > 0 && box.height > 0) {
          const inView = intersect(box, { x: 0, y: 0, width: vw, height: vh })
          if (area(inView) > 0 && !ellipsized(owner) && !tooltipped(owner)) {
            findings.push({
              kind: 'truncated', selector: cssPath(owner), name: (node.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60), rect: round(textRect),
              detail: `text ${Math.round(textRect.width)}×${Math.round(textRect.height)} cut by ${cssPath(current)} (${Math.round(box.width)}×${Math.round(box.height)}) with no ellipsis or tooltip`,
            })
          }
          break
        }
        if (scrollX || scrollY) break
      }
      if (isFloating(style)) break
      current = current.parentElement
    }
    // spill: a single-line box whose own text runs past its right edge
    const ownerStyle = getComputedStyle(owner)
    if (ownerStyle.display !== 'inline' && ownerStyle.overflowX === 'visible' && owner.scrollWidth > owner.clientWidth + 2 && owner.clientWidth > 0) {
      const box = owner.getBoundingClientRect()
      if (textRect.x + textRect.width > box.x + box.width + 2 && area(intersect(box, { x: 0, y: 0, width: vw, height: vh })) > 0) {
        findings.push({
          kind: 'spill', selector: cssPath(owner), name: (node.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 60), rect: round(textRect),
          detail: `text runs ${Math.round(textRect.x + textRect.width - (box.x + box.width))} px past its ${Math.round(box.width)} px box`,
        })
      }
    }
  }
  return findings
}

/** axe findings as layout findings. */
async function axeFindings(page: Page, scope: string | null): Promise<LayoutFinding[]> {
  const findings = await runAxe(page, { include: scope })
  return findings.map((finding) => ({
    kind: 'a11y' as const,
    selector: finding.target,
    name: finding.html,
    detail: `${finding.id} (${finding.impact ?? 'n/a'}): ${finding.help}${finding.failureSummary ? ` — ${finding.failureSummary.replace(/\s+/gu, ' ').slice(0, 200)}` : ''}`,
  }))
}

function matchesIgnore(finding: LayoutFinding, rule: LayoutLintIgnore) {
  if (rule.kind && rule.kind !== finding.kind) return false
  const selectors = [finding.selector, finding.other?.selector ?? '']
  const names = [finding.name, finding.other?.name ?? '']
  if (rule.selector && !selectors.some((value) => value.includes(rule.selector!))) return false
  if (rule.name && !names.some((value) => (typeof rule.name === 'string' ? value === rule.name : rule.name!.test(value)))) return false
  if (rule.detail && !finding.detail.includes(rule.detail)) return false
  return true
}

/** Lint the page's current state. Returns the findings not covered by `ignore`. */
export async function lintLayout(page: Page, options: LayoutLintOptions = {}): Promise<LayoutFinding[]> {
  const inPage: InPageOptions = { scope: options.scope ?? null, minTarget: options.minTarget ?? 24, minGap: options.minGap ?? 4 }
  const layout = await page.evaluate(collectLayoutFindingsInPage, inPage) as LayoutFinding[]
  const a11y = options.axe === false ? [] : await axeFindings(page, inPage.scope)
  const ignore = options.ignore ?? []
  return [...layout, ...a11y].filter((finding) => !ignore.some((rule) => matchesIgnore(finding, rule)))
}

/** One line per finding, for test failure messages and audit reports. */
export function formatLayoutFindings(findings: LayoutFinding[]): string {
  return findings.map((finding) => {
    const other = finding.other ? ` ↔ ${finding.other.name || finding.other.selector}` : ''
    return `[${finding.kind}] ${finding.name || '(unnamed)'}${other} — ${finding.detail} @ ${finding.selector}`
  }).join('\n')
}
