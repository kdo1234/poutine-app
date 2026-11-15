import type { Page } from '@playwright/test'
import { runAxe } from './axeRunner'

/**
 * Mobile layout lint: a reusable, DOM-level check of one rendered screen for the layout
 * mistakes a person notices on an iPhone — tap targets that are too small, too close or
 * on top of each other, text cut off without an ellipsis, content under the notch, the
 * home indicator or the keyboard, sideways page scrolling — plus an axe accessibility pass.
 *
 * It inspects whatever is on screen when called (run it once per surface/state), so specs
 * decide what "every surface" means. Lengths are CSS px, which are iOS points in a web view.
 *
 * Rules (each issue names its rule):
 * - `target-size`: an interactive control whose hit area (the control, or the label /
 *   `.field-control` that focuses it, plus an absolutely positioned ::before/::after
 *   hit-slop) is under `minTarget` on either axis. Inline links in
 *   running text are exempt (WCAG 2.5.8 inline exception).
 * - `target-spacing`: an undersized control whose `minTarget`-wide circle reaches another
 *   control (WCAG 2.5.8 spacing test, at the iOS 44 pt size).
 * - `target-overlap`: a control whose centre is covered by a different control.
 * - `text-clipped`: text cut off by `overflow: hidden/clip` without `text-overflow: ellipsis`,
 *   a line clamp or a fade-out mask.
 * - `icon-overlap`: an icon drawn over the text (or an input's text area) of its own control,
 *   e.g. a search field's magnifier over the placeholder at a large text size.
 * - `unsafe-area`: fixed/sticky chrome with a control inside the top/bottom unsafe band.
 * - `scroll-end-obscured`: a scroller's last content, scrolled to the end, still ends under
 *   the unsafe band, the keyboard, or fixed chrome (tab bar, pill, floating button).
 * - `keyboard-covers`: the focused field (or the keyboard pill) is under the keyboard.
 * - `horizontal-overflow`: the page scrolls sideways, or content pokes past the screen edge
 *   outside a horizontal scroller.
 * - `axe`: axe-core WCAG 2.x A/AA violations.
 *
 * Mark a deliberate exception in markup with `data-layout-lint-ignore` (whole subtree) and
 * say why next to it; specs can also pass `ignore` selectors.
 */

type LayoutLintRule =
  | 'target-size'
  | 'target-spacing'
  | 'target-overlap'
  | 'text-clipped'
  | 'icon-overlap'
  | 'unsafe-area'
  | 'scroll-end-obscured'
  | 'keyboard-covers'
  | 'horizontal-overflow'
  | 'axe'

export type LayoutIssue = { rule: LayoutLintRule; target: string; detail: string }

export type LayoutLintOptions = {
  /** Root to inspect (default the whole document). */
  scope?: string
  /** Minimum hit-target edge (default 44, the iOS HIG size). */
  minTarget?: number
  /** Unsafe bands the platform reserves (default iPhone 16 portrait: 59 top, 34 bottom). */
  safeArea?: { top: number; bottom: number }
  /** Height of the software keyboard when it is up (0 = hidden). */
  keyboardHeight?: number
  /** Subtrees to skip entirely (in addition to `[data-layout-lint-ignore]`). */
  ignore?: string[]
  /** Rules to skip for this call. */
  skipRules?: LayoutLintRule[]
  /** Scroll every scroller to its end to check `scroll-end-obscured` (default true). */
  checkScrollEnds?: boolean
}

const iphone16SafeArea = { top: 59, bottom: 34 }

type DomLintArgs = Required<Omit<LayoutLintOptions, 'skipRules'>> & { skipRules: LayoutLintRule[] }

/** Runs the lint on the current screen and returns every issue found. */
export async function lintMobileLayout(page: Page, options: LayoutLintOptions = {}): Promise<LayoutIssue[]> {
  const args: DomLintArgs = {
    scope: options.scope ?? 'body',
    minTarget: options.minTarget ?? 44,
    safeArea: options.safeArea ?? iphone16SafeArea,
    keyboardHeight: options.keyboardHeight ?? 0,
    ignore: options.ignore ?? [],
    skipRules: options.skipRules ?? [],
    checkScrollEnds: options.checkScrollEnds ?? true,
  }
  const issues = await page.evaluate(domLint, args)
  if (!args.skipRules.includes('axe')) issues.push(...await axeIssues(page, args.scope, args.ignore))
  return issues
}

/** One line per issue, for readable assertion diffs. */
export function formatLayoutIssues(issues: LayoutIssue[]) {
  return issues.map((issue) => `${issue.rule}: ${issue.target} — ${issue.detail}`)
}

async function axeIssues(page: Page, scope: string, ignore: string[]): Promise<LayoutIssue[]> {
  const findings = await runAxe(page, { include: scope, exclude: ['[data-layout-lint-ignore]', ...ignore] })
  return findings.map((finding) => {
    const summary = finding.failureSummary.split('\n').slice(1, 2).join(' ').trim()
    return {
      rule: 'axe' as const,
      target: finding.target.slice(0, 120),
      detail: `${finding.id}: ${finding.help}${summary ? ` (${summary.slice(0, 140)})` : ''}`,
    }
  })
}

/** Runs inside the page. Must be self-contained (serialised by Playwright). */
function domLint(args: DomLintArgs): LayoutIssue[] {
  const issues: LayoutIssue[] = []
  const skip = new Set(args.skipRules)
  // One computed style per element per run: the checks walk ancestors many times.
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (element: Element): CSSStyleDeclaration => {
    let style = styles.get(element)
    if (!style) {
      style = window.getComputedStyle(element)
      styles.set(element, style)
    }
    return style
  }
  const hiddenCache = new Map<Element, boolean>()
  const add = (rule: LayoutLintRule, element: Element | string, detail: string) => {
    if (skip.has(rule)) return
    issues.push({ rule, target: typeof element === 'string' ? element : describe(element), detail })
  }
  const root = document.querySelector(args.scope) ?? document.body
  const vw = window.innerWidth
  const vh = window.innerHeight
  const ignoreSelector = ['[data-layout-lint-ignore]', ...args.ignore].join(', ')

  function describe(element: Element) {
    const html = element as HTMLElement
    const label = html.getAttribute('aria-label') ?? html.getAttribute('title') ?? html.getAttribute('placeholder')
      ?? (html.innerText ?? html.textContent ?? '').trim().replace(/\s+/g, ' ')
    const classes = [...element.classList].slice(0, 2).map((name) => `.${name}`).join('')
    return `${element.tagName.toLowerCase()}${classes}${label ? ` "${label.slice(0, 40)}"` : ''}`
  }
  const round = (value: number) => Math.round(value)
  const ignored = (element: Element) => Boolean(element.closest(ignoreSelector))
  const hiddenByAncestor = (element: Element): boolean => {
    const cached = hiddenCache.get(element)
    if (cached !== undefined) return cached
    const style = styleOf(element)
    const hidden = style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05
      || element.getAttribute('aria-hidden') === 'true' || element.hasAttribute('inert')
      || (element.parentElement ? hiddenByAncestor(element.parentElement) : false)
    hiddenCache.set(element, hidden)
    return hidden
  }
  /** Screen-reader-only text (the 1px clipped `.sr-only` pattern) is meant to be invisible. */
  const visuallyHidden = (element: Element) => {
    for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
      const rect = node.getBoundingClientRect()
      const style = styleOf(node)
      if ((rect.width <= 1 || rect.height <= 1) && (style.overflow !== 'visible' || style.position === 'absolute')) return true
      if (style.clipPath === 'inset(50%)' || style.clip === 'rect(0px, 0px, 0px, 0px)') return true
    }
    return false
  }
  /** The fixed-position layer (drawer, sheet, floating button) an element renders in, or null for the page. */
  const layerOf = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (styleOf(node).position === 'fixed') return node
    }
    return null
  }
  const clipsX = (style: CSSStyleDeclaration) => style.overflowX !== 'visible'
  const clipsY = (style: CSSStyleDeclaration) => style.overflowY !== 'visible'
  /** The part of `element` that is actually on screen (clipped by overflow ancestors and the viewport). */
  const visibleRect = (element: Element) => {
    const rect = element.getBoundingClientRect()
    let left = rect.left
    let top = rect.top
    let right = rect.right
    let bottom = rect.bottom
    for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = styleOf(node)
      if (style.position === 'fixed') break
      if (!clipsX(style) && !clipsY(style)) continue
      const clip = node.getBoundingClientRect()
      if (clipsX(style)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right) }
      if (clipsY(style)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom) }
    }
    left = Math.max(left, 0)
    top = Math.max(top, 0)
    right = Math.min(right, vw)
    bottom = Math.min(bottom, vh)
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  }
  const inFixedChrome = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const position = styleOf(node).position
      if (position === 'fixed' || position === 'sticky') return node
    }
    return null
  }

  /** A control's touch area includes an invisible absolutely positioned ::before/::after hit-slop. */
  const withHitSlop = (element: Element, rect: DOMRect) => {
    let { left, top, right, bottom } = rect
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(element, pseudo)
      if (style.content === 'none' || style.content === 'normal' || style.position !== 'absolute' || style.pointerEvents === 'none') continue
      const inset = (value: string) => (value.endsWith('px') ? Number.parseFloat(value) : 0)
      left = Math.min(left, rect.left + inset(style.left))
      top = Math.min(top, rect.top + inset(style.top))
      right = Math.max(right, rect.right - inset(style.right))
      bottom = Math.max(bottom, rect.bottom - inset(style.bottom))
    }
    return new DOMRect(left, top, right - left, bottom - top)
  }

  // ---- Interactive targets ----
  const targetSelector = [
    'button', 'a[href]', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="switch"]', '[role="tab"]',
    '[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]', '[role="option"]', '[role="radio"]',
  ].join(', ')
  type Target = { element: HTMLElement; hit: DOMRect; visible: ReturnType<typeof visibleRect> }
  const targets: Target[] = []
  for (const element of root.querySelectorAll<HTMLElement>(targetSelector)) {
    const box = element.getBoundingClientRect()
    if (box.width < 1 || box.height < 1 || box.bottom < 0 || box.top > vh) continue
    if (ignored(element) || hiddenByAncestor(element)) continue
    if ((element as HTMLButtonElement).disabled && element.tagName !== 'INPUT') continue
    // A disabled, non-interactive row (a picker's "No matches" option) is not a tap target.
    if (element.getAttribute('aria-disabled') === 'true' && element.tagName === 'SPAN') continue
    if (styleOf(element).pointerEvents === 'none') continue
    const own = element.getBoundingClientRect()
    if (own.width < 1 || own.height < 1) continue
    // An input's hit area is the label / field wrapper that focuses it.
    const wrapper = element.matches('input, select, textarea') ? element.closest('label, .field-control') : null
    const hit = withHitSlop(element, (wrapper ?? element).getBoundingClientRect())
    const visible = visibleRect(element)
    if (visible.width < 1 || visible.height < 1 || visuallyHidden(element)) continue
    // Under an open drawer, sheet or dialog (a large layer over it) the control is not reachable; skip it.
    const onTop = document.elementFromPoint((visible.left + visible.right) / 2, (visible.top + visible.bottom) / 2)
    const topLayer = onTop ? layerOf(onTop) : null
    if (topLayer && topLayer !== layerOf(element) && !topLayer.contains(element)) {
      const layerRect = topLayer.getBoundingClientRect()
      if (layerRect.width * layerRect.height >= vw * vh * 0.4) continue
    }
    // A control nested inside another control is one target (e.g. a label span button).
    targets.push({ element, hit, visible })
  }
  const isInlineLink = (element: HTMLElement) => {
    if (!element.matches('a')) return false
    const block = element.closest('p, li, td, blockquote, .markdown-body, [contenteditable="true"]')
    if (!block) return false
    const blockText = (block.textContent ?? '').trim()
    return blockText.length > (element.textContent ?? '').trim().length + 2
  }
  const inEditableText = (element: HTMLElement) => Boolean(element.closest('[contenteditable="true"]')) && !element.matches('[contenteditable="true"]')
  const related = (a: Element, b: Element) => a === b || a.contains(b) || b.contains(a)
    || (a.closest('label') !== null && a.closest('label') === b.closest('label'))

  const undersized: Target[] = []
  for (const target of targets) {
    const { element, hit } = target
    if (element.matches('[contenteditable="true"], textarea') || isInlineLink(element) || inEditableText(element)) continue
    if (element.matches('input[type="range"]') && hit.height >= args.minTarget - 0.5) continue
    // Only one extent needs to be within the screen for the size to be meaningful; judge the full rect.
    if (hit.width >= args.minTarget - 0.5 && hit.height >= args.minTarget - 0.5) continue
    undersized.push(target)
    add('target-size', element, `${round(hit.width)}×${round(hit.height)} (min ${args.minTarget})`)
  }

  // WCAG 2.5.8 spacing at the iOS size: a minTarget circle on an undersized target's
  // centre must not reach another target.
  const radius = args.minTarget / 2
  const reported = new Set<string>()
  for (const small of undersized) {
    const cx = (small.hit.left + small.hit.right) / 2
    const cy = (small.hit.top + small.hit.bottom) / 2
    for (const other of targets) {
      if (other === small || related(other.element, small.element)) continue
      const nearestX = Math.max(other.hit.left, Math.min(cx, other.hit.right))
      const nearestY = Math.max(other.hit.top, Math.min(cy, other.hit.bottom))
      const distance = Math.hypot(nearestX - cx, nearestY - cy)
      if (distance >= radius - 0.5) continue
      const key = [describe(small.element), describe(other.element)].sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0)).join('|')
      if (reported.has(key)) continue
      reported.add(key)
      add('target-spacing', small.element, `${round(distance)}px from ${describe(other.element)}`)
    }
  }

  // Overlap: the control on top at this control's centre is a different control.
  for (const target of targets) {
    const { visible, element } = target
    const x = (visible.left + visible.right) / 2
    const y = (visible.top + visible.bottom) / 2
    const onTop = document.elementFromPoint(x, y)
    if (!onTop || related(onTop, element) || ignored(onTop)) continue
    const covering = onTop.closest<HTMLElement>(targetSelector)
    // Only controls in the same layer collide: a drawer or sheet over the page makes the page
    // inert, and floating chrome over scrolled content is judged at the scroll end instead.
    if (covering && !related(covering, element) && layerOf(covering) === layerOf(element) && targets.some((other) => other.element === covering)) {
      add('target-overlap', element, `covered by ${describe(covering)} at ${round(x)},${round(y)}`)
    }
  }

  // ---- Clipped text ----
  const textElements = [...root.querySelectorAll<HTMLElement>('*')].filter((element) => {
    if (ignored(element) || element.closest('[contenteditable="true"], textarea, input, svg, pre, code, .cm-editor, canvas')) return false
    return [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 1)
  })
  for (const element of textElements) {
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > vh) continue
    if (hiddenByAncestor(element) || visuallyHidden(element)) continue
    const style = styleOf(element)
    const clamped = style.webkitLineClamp !== 'none' && style.webkitLineClamp !== '' && style.webkitLineClamp !== undefined
    // A mask (fade-out) marks a deliberate truncation, like an ellipsis.
    const faded = (style.maskImage && style.maskImage !== 'none') || (style.webkitMaskImage && style.webkitMaskImage !== 'none')
    if (style.textOverflow === 'ellipsis' || clamped || faded) continue
    // Own box clipping.
    if (clipsX(style) && element.scrollWidth > element.clientWidth + 1 && style.overflowX !== 'auto' && style.overflowX !== 'scroll') {
      add('text-clipped', element, `text ${element.scrollWidth}px wide in a ${element.clientWidth}px box, no ellipsis`)
      continue
    }
    if (clipsY(style) && element.scrollHeight > element.clientHeight + 2 && style.overflowY !== 'auto' && style.overflowY !== 'scroll') {
      add('text-clipped', element, `text ${element.scrollHeight}px tall in a ${element.clientHeight}px box, no line clamp`)
      continue
    }
    // Cut by a clipping ancestor (a fixed-width chip, or a vertical scroller that hides its
    // sideways overflow). A horizontal scroller is fine (the text can be scrolled to), and so
    // is vertical overflow of a vertical scroller.
    for (let node = element.parentElement; node && node !== root.parentElement; node = node.parentElement) {
      const parentStyle = styleOf(node)
      if (parentStyle.position === 'fixed') break
      const scrollsX = ['auto', 'scroll'].includes(parentStyle.overflowX)
      const scrollsY = ['auto', 'scroll'].includes(parentStyle.overflowY)
      if (scrollsX) break
      const cutsX = clipsX(parentStyle)
      const cutsY = clipsY(parentStyle) && !scrollsY
      if (!cutsX && !cutsY) continue
      if (parentStyle.textOverflow === 'ellipsis') break
      const clip = node.getBoundingClientRect()
      const overX = cutsX && (rect.right > clip.right + 1 || rect.left < clip.left - 1)
      const overY = cutsY && (rect.bottom > clip.bottom + 2 || rect.top < clip.top - 2)
      if (overX || overY) {
        add('text-clipped', element, `cut by ${describe(node)} (${overX ? 'width' : 'height'})`)
        break
      }
      if (scrollsY) break
    }
  }

  // ---- Icons over their own control's text ----
  const overlaps = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
  for (const control of root.querySelectorAll<HTMLElement>('button, label, [role="button"], .field-control, .search-input')) {
    if (ignored(control) || hiddenByAncestor(control)) continue
    const icons = [...control.querySelectorAll<SVGElement>('svg')].filter((icon) => {
      const rect = icon.getBoundingClientRect()
      return rect.width >= 8 && rect.height >= 8 && !hiddenByAncestor(icon)
    })
    if (icons.length === 0) continue
    const textRects: DOMRect[] = []
    const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node.textContent ?? '').trim() || !node.parentElement || hiddenByAncestor(node.parentElement) || visuallyHidden(node.parentElement)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      textRects.push(...[...range.getClientRects()].filter((rect) => rect.width > 0))
    }
    for (const field of control.querySelectorAll<HTMLElement>('input:not([type="checkbox"]):not([type="radio"]), textarea')) {
      if (hiddenByAncestor(field)) continue
      const rect = field.getBoundingClientRect()
      const style = styleOf(field)
      const left = rect.left + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.borderLeftWidth)
      const right = rect.right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth)
      if (right > left) textRects.push(new DOMRect(left, rect.top, right - left, rect.height))
    }
    const hit = icons.find((icon) => textRects.some((rect) => overlaps(icon.getBoundingClientRect(), rect)))
    if (hit) {
      const rect = hit.getBoundingClientRect()
      add('icon-overlap', control, `a ${Math.round(rect.width)}px icon overlaps the control's text`)
    }
  }

  // ---- Unsafe bands: fixed chrome must keep controls out of the notch / home indicator. ----
  const bottomBand = vh - args.safeArea.bottom
  const keyboardTop = vh - args.keyboardHeight
  for (const target of targets) {
    const chrome = inFixedChrome(target.element)
    if (!chrome) continue
    const { visible, element } = target
    if (visible.top < args.safeArea.top - 0.5 && visible.bottom > 0) add('unsafe-area', element, `top ${round(visible.top)} is inside the ${args.safeArea.top}pt status-bar band`)
    else if (visible.bottom > bottomBand + 0.5 && args.keyboardHeight === 0) add('unsafe-area', element, `bottom ${round(visible.bottom)} is inside the ${args.safeArea.bottom}pt home-indicator band`)
    else if (args.keyboardHeight > 0 && visible.bottom > keyboardTop + 0.5) add('keyboard-covers', element, `bottom ${round(visible.bottom)} is under the keyboard (top ${round(keyboardTop)})`)
  }

  // ---- Keyboard: the focused field and the keyboard pill stay above it. ----
  if (args.keyboardHeight > 0) {
    const active = document.activeElement as HTMLElement | null
    if (active && active !== document.body && root.contains(active)) {
      let focusRect = active.getBoundingClientRect()
      if (active.isContentEditable) {
        const selection = window.getSelection()
        const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
        const caret = range?.getClientRects()[0] ?? range?.getBoundingClientRect()
        if (caret && caret.height > 0) focusRect = caret
      }
      const bottom = Math.min(focusRect.bottom, focusRect.top + 44)
      if (bottom > keyboardTop + 0.5) add('keyboard-covers', active, `focused ${active.isContentEditable ? 'caret' : 'field'} bottom ${round(bottom)} is under the keyboard (top ${round(keyboardTop)})`)
    }
  }

  // ---- Scroll ends: the last content clears the home indicator, keyboard and fixed chrome. ----
  if (args.checkScrollEnds && !skip.has('scroll-end-obscured')) {
    const scrollers = [root, ...root.querySelectorAll<HTMLElement>('*')].filter((element): element is HTMLElement => {
      if (!(element instanceof HTMLElement) || ignored(element) || element.closest('[contenteditable="true"]')) return false
      const style = styleOf(element)
      return ['auto', 'scroll'].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 2 && element.clientHeight > 80
    })
    const fixedChrome = [...document.querySelectorAll<HTMLElement>('body *')].filter((element) => {
      const style = styleOf(element)
      if (style.position !== 'fixed' || hiddenByAncestor(element) || ignored(element)) return false
      const rect = element.getBoundingClientRect()
      // Backdrops and full-screen layers are not chrome over content.
      return rect.width > 0 && rect.height > 0 && rect.height < vh * 0.5
    })
    for (const scroller of scrollers) {
      const before = scroller.scrollTop
      scroller.scrollTop = scroller.scrollHeight
      const scrollerRect = scroller.getBoundingClientRect()
      const content = [...scroller.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], p, li, h2, h3, h4, label, [role="button"]')]
        .filter((element) => !hiddenByAncestor(element) && !ignored(element) && element.getClientRects().length > 0)
        .filter((element) => {
          // Only this scroller's own content (not a nested scroller's).
          for (let node = element.parentElement; node && node !== scroller; node = node.parentElement) {
            const style = styleOf(node)
            if (['auto', 'scroll'].includes(style.overflowY) && node.scrollHeight > node.clientHeight + 2) return false
            if (style.position === 'fixed') return false
          }
          return true
        })
      if (content.length > 0) {
        const last = content.reduce((a, b) => (b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a), content[0] as (typeof content)[number])
        const lastRect = last.getBoundingClientRect()
        if (lastRect.bottom <= scrollerRect.bottom + 1 && lastRect.top < vh) {
          const limit = args.keyboardHeight > 0 ? keyboardTop : bottomBand
          const cover = fixedChrome.find((chrome) => {
            if (scroller.contains(chrome) || chrome.contains(scroller)) return false
            const rect = chrome.getBoundingClientRect()
            return rect.left < lastRect.right - 1 && rect.right > lastRect.left + 1 && rect.top < lastRect.bottom - 1 && rect.bottom > lastRect.top + 1
          })
          if (lastRect.bottom > limit + 1) add('scroll-end-obscured', last, `scrolled to the end of ${describe(scroller)}, last content ends at ${round(lastRect.bottom)} (visible limit ${round(limit)})`)
          else if (cover) add('scroll-end-obscured', last, `scrolled to the end of ${describe(scroller)}, last content is under ${describe(cover)}`)
        }
      }
      scroller.scrollTop = before
    }
  }

  // ---- Horizontal overflow ----
  const scrolling = document.scrollingElement
  if (scrolling && scrolling.scrollWidth > vw + 1) add('horizontal-overflow', 'document', `page is ${scrolling.scrollWidth}px wide on a ${vw}px screen`)
  const poking: Element[] = []
  for (const element of root.querySelectorAll<HTMLElement>('*')) {
    if (ignored(element) || poking.some((parent) => parent.contains(element))) continue
    const rect = element.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > vh) continue
    if (rect.right <= vw + 1 && rect.left >= -1) continue
    if (hiddenByAncestor(element) || element.closest('svg')) continue
    // Fine inside a horizontal scroller (it can be scrolled to). A clipping ancestor that
    // only hides the overflow still cuts the content off at the screen edge: report it.
    let contained = false
    let cutBy: Element | null = null
    for (let node = element.parentElement; node; node = node.parentElement) {
      const style = styleOf(node)
      if (['auto', 'scroll'].includes(style.overflowX)) { contained = true; break }
      if (clipsX(style)) {
        const clip = node.getBoundingClientRect()
        if (clip.right <= vw + 1 && clip.left >= -1) {
          if (rect.right > clip.right + 1 || rect.left < clip.left - 1) cutBy = node
          else contained = true
          break
        }
      }
      if (style.position === 'fixed') {
        // Off-screen drawers/sheets parked with a transform are not overflow.
        if (style.transform !== 'none' || node.getBoundingClientRect().right <= 0 || node.getBoundingClientRect().left >= vw) contained = true
        break
      }
    }
    if (contained) continue
    const style = styleOf(element)
    if (style.position === 'fixed' && (rect.right <= 0 || rect.left >= vw || style.transform !== 'none')) continue
    poking.push(element)
    add('horizontal-overflow', element, `spans ${round(rect.left)}…${round(rect.right)} on a ${vw}px screen${cutBy ? `, cut off by ${describe(cutBy)}` : ''}`)
  }

  return issues
}
