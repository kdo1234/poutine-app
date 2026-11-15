import { useEffect } from 'react'
import { describeElement, recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import { requestFrame } from './animationFrame'
import { errorMessage } from '../domain/errors.ts'
import { isMobileBuild } from '../domain/mobileBuild.ts'
import { nowMs } from '../domain/dateKeys'

type PoutineInputKind =
  | 'objectName'
  | 'personFirstName'
  | 'personLastName'
  | 'objectId'
  | 'objectSearch'
  | 'markdownBody'
  | 'transcriptText'
  | 'chatComposer'
  | 'url'
  | 'date'
  | 'number'
  | 'promptTemplate'

export type MobileKeyboardState = {
  visible: boolean
  height: number
  animationDurationMs: number
  focusedElement: HTMLElement | null
  inputKind?: PoutineInputKind
}

type KeyboardListenerHandle = { remove(): void }
type KeyboardInfo = { keyboardHeight?: number; duration?: number; animationDuration?: number }
type StartOptions = { force?: boolean }

const defaultKeyboardState: MobileKeyboardState = {
  visible: false,
  height: 0,
  animationDurationMs: 220,
  focusedElement: null,
}

const scrollContainerSelector = [
  '.screen-scroll-scroll',
  '.screen-scroll-form',
  '.screen-scroll-list',
  '.screen-scroll-tool',
  '.screen-scroll-chat',
  '.object-form',
  '.inner-list-scroll',
  '.main-dock-list',
  '.messages',
  '.phone-navigation-body',
  '.workspace-tab-panel',
].join(',')

let state = defaultKeyboardState
let startCount = 0
let started = false
let removeShow: (() => void) | null = null
let removeWillHide: (() => void) | null = null
let removeHide: (() => void) | null = null
let removeVisualViewport: (() => void) | null = null
let removeFocusIn: (() => void) | null = null
let removeFocusOut: (() => void) | null = null
const subscribers = new Set<(next: MobileKeyboardState) => void>()
const mobileTextEntryFocusGraceMs = 3000
const mobileKeyboardHideFocusGraceMs = 1200
let recentTextEntryFocusUntilMs = 0
let lastTextEntryFocusAtMs = 0
let lastViewportDiagnosticAtMs = 0
const nonTextInputTypes = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'time',
  'radio',
  'range',
  'reset',
  'submit',
  'week',
])

export function normalizeKeyboardHeight(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

export function keyboardAnimationDurationMs(info: KeyboardInfo | undefined): number {
  const raw = Number(info?.duration ?? info?.animationDuration)
  if (!Number.isFinite(raw) || raw <= 0) return 220
  return raw <= 10 ? Math.round(raw * 1000) : Math.round(raw)
}

export function currentMobileKeyboardState(): MobileKeyboardState {
  return state
}

/**
 * Subscribes to keyboard inset changes without forcing a React re-render.
 * Used by layout code (e.g. AnchoredPopover) that only needs to re-run an
 * imperative measurement — such as `--keyboard-height` clamping — when the
 * keyboard shows, hides, or resizes.
 */
export function subscribeMobileKeyboardInsets(listener: (next: MobileKeyboardState) => void): () => void {
  subscribers.add(listener)
  return () => subscribers.delete(listener)
}

export function isTextEntryElement(element: Element | null | undefined): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false
  if (
    element.isContentEditable
    || element.getAttribute('contenteditable') === 'true'
    || element.closest('[contenteditable="true"]')
  ) return true
  if (element instanceof HTMLTextAreaElement) return true
  if (!(element instanceof HTMLInputElement)) return false
  return !nonTextInputTypes.has(element.type.toLowerCase())
}

export function isMobileTextEntryFocused(): boolean {
  const tracked = state.focusedElement && document.contains(state.focusedElement)
    ? state.focusedElement
    : null
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (isTextEntryElement(tracked ?? active)) return true
  return nowMs() < recentTextEntryFocusUntilMs
}

export function startMobileKeyboardInsets(options: StartOptions = {}): () => void {
  if (!isMobileKeyboardRuntime(options)) return () => {}
  startCount += 1
  if (!started) {
    started = true
    installRootVariables(state)
    installFocusTracking()
    installVisualViewportTracking()
    void installKeyboardListeners()
  }
  return () => {
    startCount = Math.max(0, startCount - 1)
    if (startCount > 0) return
    stopMobileKeyboardInsets()
  }
}

export function stopMobileKeyboardInsets(): void {
  started = false
  removeShow?.()
  removeWillHide?.()
  removeHide?.()
  removeVisualViewport?.()
  removeFocusIn?.()
  removeFocusOut?.()
  removeShow = null
  removeWillHide = null
  removeHide = null
  removeVisualViewport = null
  removeFocusIn = null
  removeFocusOut = null
  state = defaultKeyboardState
  recentTextEntryFocusUntilMs = 0
  lastTextEntryFocusAtMs = 0
  removeRootVariables()
  notify()
}

export function useMobileKeyboardInsets(): MobileKeyboardState {
  useEffect(() => startMobileKeyboardInsets(), [])

  return currentMobileKeyboardState()
}

function isMobileKeyboardRuntime(options: StartOptions): boolean {
  if (options.force) return true
  return isMobileBuild()
}

async function installKeyboardListeners() {
  let disposed = false
  const removeIfDisposed = (handle: KeyboardListenerHandle) => {
    if (disposed || !started) handle.remove()
  }

  try {
    const { Keyboard } = await import('@capacitor/keyboard')
    if (!started) {
      disposed = true
      return
    }
    recordKeyboardDiagnostic('listeners_installed', { state: keyboardStateDetails() })
    const showHandle = await Keyboard.addListener('keyboardWillShow', (info: KeyboardInfo) => {
      const height = normalizeKeyboardHeight(info.keyboardHeight)
      recordKeyboardDiagnostic('keyboard_will_show', {
        rawHeight: info.keyboardHeight,
        height,
        duration: info.duration,
        animationDuration: info.animationDuration,
        state: keyboardStateDetails(),
        activeElement: elementDiagnostic(document.activeElement),
      })
      updateState({
        visible: height > 0,
        height,
        animationDurationMs: keyboardAnimationDurationMs(info),
      })
      // The web view does not resize (Keyboard.resize = 'none'): the keyboard now covers
      // the bottom of the screen. The focus-time scroll ran before it appeared, so reveal
      // the focused field again against the new keyboard-sized scroll padding.
      if (height > 0) revealFocusedTextEntry()
    })
    removeShow = () => { void showHandle.remove() }
    removeIfDisposed(showHandle)

    const willHideHandle = await Keyboard.addListener('keyboardWillHide', () => {
      const ignore = shouldIgnoreTransientKeyboardHide()
      recordKeyboardDiagnostic('keyboard_will_hide', {
        ignored: ignore,
        state: keyboardStateDetails(),
        activeElement: elementDiagnostic(document.activeElement),
        msSinceTextFocus: Math.round(nowMs() - lastTextEntryFocusAtMs),
      })
      if (ignore) return
      hideMobileKeyboardState()
    })
    removeWillHide = () => { void willHideHandle.remove() }
    removeIfDisposed(willHideHandle)

    const hideHandle = await Keyboard.addListener('keyboardDidHide', () => {
      const ignore = shouldIgnoreTransientKeyboardHide()
      recordKeyboardDiagnostic('keyboard_did_hide', {
        ignored: ignore,
        state: keyboardStateDetails(),
        activeElement: elementDiagnostic(document.activeElement),
        msSinceTextFocus: Math.round(nowMs() - lastTextEntryFocusAtMs),
      })
      if (ignore) return
      hideMobileKeyboardState()
    })
    removeHide = () => { void hideHandle.remove() }
    removeIfDisposed(hideHandle)
  } catch (error) {
    recordKeyboardDiagnostic('listeners_failed', {
      error: errorMessage(error),
    })
    // The desktop/test renderer and older mobile builds may not have the
    // Capacitor keyboard plugin. Keep the zero-inset CSS variables installed.
  }
}

function installFocusTracking() {
  const onFocusIn = (event: FocusEvent) => {
    const focusedElement = event.target instanceof HTMLElement ? event.target : null
    if (isTextEntryElement(focusedElement)) {
      lastTextEntryFocusAtMs = nowMs()
      recentTextEntryFocusUntilMs = nowMs() + mobileTextEntryFocusGraceMs
    } else {
      recentTextEntryFocusUntilMs = 0
    }
    recordKeyboardDiagnostic('focus_in', {
      element: elementDiagnostic(focusedElement),
      isTextEntry: isTextEntryElement(focusedElement),
      inputKind: focusedElement ? inputKindForElement(focusedElement) : undefined,
      state: keyboardStateDetails(),
    })
    updateState({ focusedElement, inputKind: focusedElement ? inputKindForElement(focusedElement) : undefined })
    if (isTextEntryElement(focusedElement)) scrollFocusedElementIntoView(focusedElement)
  }
  const onFocusOut = (event: FocusEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null
    if (isTextEntryElement(event.target instanceof Element ? event.target : null)) {
      recentTextEntryFocusUntilMs = nowMs() + mobileTextEntryFocusGraceMs
    }
    recordKeyboardDiagnostic('focus_out', {
      element: elementDiagnostic(target),
      isTextEntry: isTextEntryElement(target),
      relatedTarget: elementDiagnostic(event.relatedTarget),
      state: keyboardStateDetails(),
    })
    if (event.target === state.focusedElement) updateState({ focusedElement: null, inputKind: undefined })
  }

  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('focusout', onFocusOut)
  removeFocusIn = () => document.removeEventListener('focusin', onFocusIn)
  removeFocusOut = () => document.removeEventListener('focusout', onFocusOut)
}

function installVisualViewportTracking() {
  const viewport = window.visualViewport
  if (!viewport) return

  const onViewportChange = () => {
    const height = visualViewportKeyboardHeight(viewport)
    const focusedElement = state.focusedElement && document.contains(state.focusedElement)
      ? state.focusedElement
      : null
    if (!isTextEntryElement(focusedElement)) {
      if (!state.visible && state.height === 0) return
      recordViewportDiagnostic('visual_viewport_without_text_focus', viewport, height, focusedElement)
      updateState({
        visible: false,
        height: 0,
        animationDurationMs: 0,
      })
      return
    }
    if (!state.visible && height === 0) return
    if (height !== state.height || nowMs() - lastViewportDiagnosticAtMs > 1000) {
      recordViewportDiagnostic('visual_viewport_changed', viewport, height, focusedElement)
      lastViewportDiagnosticAtMs = nowMs()
    }
    updateState({
      visible: height > 0,
      height,
      animationDurationMs: 0,
    })
  }

  viewport.addEventListener('resize', onViewportChange)
  viewport.addEventListener('scroll', onViewportChange)
  removeVisualViewport = () => {
    viewport.removeEventListener('resize', onViewportChange)
    viewport.removeEventListener('scroll', onViewportChange)
  }
  onViewportChange()
}

export function visualViewportKeyboardHeight(viewport: Pick<VisualViewport, 'height' | 'offsetTop'>): number {
  const layoutHeight = window.innerHeight || document.documentElement.clientHeight
  const bottomInset = layoutHeight - viewport.height - viewport.offsetTop
  return bottomInset > 1 ? Math.round(bottomInset) : 0
}

function inputKindForElement(element: HTMLElement): PoutineInputKind | undefined {
  const holder = element.closest<HTMLElement>('[data-input-kind], [data-poutine-input-kind]')
  const value = holder?.dataset.inputKind ?? holder?.dataset.poutineInputKind
  return isPoutineInputKind(value) ? value : undefined
}

function isPoutineInputKind(value: string | undefined): value is PoutineInputKind {
  return Boolean(value && [
    'objectName',
    'personFirstName',
    'personLastName',
    'objectId',
    'objectSearch',
    'markdownBody',
    'transcriptText',
    'chatComposer',
    'url',
    'date',
    'number',
    'promptTemplate',
  ].includes(value))
}

function isScrollableContainer(el: HTMLElement): boolean {
  const style = getComputedStyle(el)
  const oy = style.overflowY
  return oy === 'auto' || oy === 'scroll'
}

function scrollFocusedElementIntoView(element: HTMLElement) {
  if (inputKindForElement(element) === 'chatComposer') {
    recordKeyboardDiagnostic('skip_scroll_focused_chat_composer', {
      element: elementDiagnostic(element),
      state: keyboardStateDetails(),
    })
    return
  }
  const container = element.closest<HTMLElement>(scrollContainerSelector)
  if (!container || !isScrollableContainer(container)) return
  const schedule = requestFrame
  schedule(() => {
    if (!document.contains(element)) return
    recordKeyboardDiagnostic('scroll_focused_element_into_view', {
      element: elementDiagnostic(element),
      container: elementDiagnostic(container),
      containerScrollTop: Math.round(container.scrollTop),
    })
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

function revealFocusedTextEntry() {
  const tracked = state.focusedElement && document.contains(state.focusedElement) ? state.focusedElement : null
  const focused = tracked ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  if (focused && isTextEntryElement(focused)) scrollFocusedElementIntoView(focused)
}

function hideMobileKeyboardState() {
  recordKeyboardDiagnostic('hide_state_applied', {
    state: keyboardStateDetails(),
    activeElement: elementDiagnostic(document.activeElement),
  })
  updateState({
    visible: false,
    height: 0,
    animationDurationMs: keyboardAnimationDurationMs(undefined),
  })
}

function shouldIgnoreTransientKeyboardHide(): boolean {
  if (!state.visible || state.height <= 0) return false
  if (!hasCurrentTextEntryFocus()) return false
  return nowMs() - lastTextEntryFocusAtMs <= mobileKeyboardHideFocusGraceMs
}

function hasCurrentTextEntryFocus(): boolean {
  const tracked = state.focusedElement && document.contains(state.focusedElement)
    ? state.focusedElement
    : null
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  return isTextEntryElement(tracked ?? active)
}

function updateState(patch: Partial<MobileKeyboardState>) {
  const previous = state
  state = { ...state, ...patch }
  if (
    previous.visible !== state.visible
    || previous.height !== state.height
    || previous.focusedElement !== state.focusedElement
    || previous.inputKind !== state.inputKind
  ) {
    recordKeyboardDiagnostic('state_changed', {
      previous: keyboardStateDetails(previous),
      next: keyboardStateDetails(state),
      activeElement: elementDiagnostic(document.activeElement),
    })
  }
  installRootVariables(state)
  notify()
}

function notify() {
  subscribers.forEach((subscriber) => subscriber(state))
}

function installRootVariables(next: MobileKeyboardState) {
  const root = document.documentElement
  root.style.setProperty('--keyboard-height', `${next.height}px`)
  root.style.setProperty('--mobile-visible-bottom-inset', `${next.height}px`)
  root.style.setProperty('--mobile-keyboard-transition-duration', `${next.animationDurationMs}ms`)
}

function removeRootVariables() {
  const root = document.documentElement
  root.style.removeProperty('--keyboard-height')
  root.style.removeProperty('--mobile-visible-bottom-inset')
  root.style.removeProperty('--mobile-keyboard-transition-duration')
}

function keyboardStateDetails(value = state) {
  return {
    visible: value.visible,
    height: value.height,
    animationDurationMs: value.animationDurationMs,
    inputKind: value.inputKind,
    focusedElement: elementDiagnostic(value.focusedElement),
    activeElement: typeof document !== 'undefined' ? elementDiagnostic(document.activeElement) : undefined,
  }
}

function elementDiagnostic(element: EventTarget | Element | null | undefined) {
  return describeElement(element, 'keyboard', inputKindForElement)
}

function recordViewportDiagnostic(event: string, viewport: VisualViewport, keyboardHeight: number, focusedElement: HTMLElement | null) {
  recordKeyboardDiagnostic(event, {
    keyboardHeight,
    viewport: {
      width: Math.round(viewport.width),
      height: Math.round(viewport.height),
      offsetTop: Math.round(viewport.offsetTop),
      offsetLeft: Math.round(viewport.offsetLeft),
      scale: viewport.scale,
    },
    window: {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    },
    focusedElement: elementDiagnostic(focusedElement),
    state: keyboardStateDetails(),
  })
}

function recordKeyboardDiagnostic(event: string, details: Record<string, unknown>) {
  recordRuntimeDiagnostic({
    category: 'keyboard',
    event,
    details,
  })
}
