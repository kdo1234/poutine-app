import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  currentMobileKeyboardState,
  isMobileTextEntryFocused,
  isTextEntryElement,
  keyboardAnimationDurationMs,
  normalizeKeyboardHeight,
  startMobileKeyboardInsets,
  stopMobileKeyboardInsets,
  useMobileKeyboardInsets,
  visualViewportKeyboardHeight,
} from './mobileKeyboardInsets'

const keyboardMock = vi.hoisted(() => {
  const listeners = new Map<string, (info: { keyboardHeight?: number; duration?: number }) => void>()
  return {
    listeners,
    addListener: vi.fn(async (eventName: string, callback: (info: { keyboardHeight?: number; duration?: number }) => void) => {
      listeners.set(eventName, callback)
      return {
        remove: vi.fn(() => listeners.delete(eventName)),
      }
    }),
  }
})

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: keyboardMock.addListener,
  },
}))

function visualViewportFixture() {
  const listeners = new Map<string, Set<EventListener>>()
  const viewport = {
    height: 900,
    offsetTop: 0,
    addEventListener: vi.fn((eventName: string, listener: EventListener) => {
      const current = listeners.get(eventName) ?? new Set<EventListener>()
      current.add(listener)
      listeners.set(eventName, current)
    }),
    removeEventListener: vi.fn((eventName: string, listener: EventListener) => {
      listeners.get(eventName)?.delete(listener)
    }),
  }
  vi.stubGlobal('innerHeight', 900)
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
  return { listeners, viewport }
}

describe('mobileKeyboardInsets', () => {
  beforeEach(() => {
    stopMobileKeyboardInsets()
    keyboardMock.listeners.clear()
    keyboardMock.addListener.mockClear()
    document.documentElement.removeAttribute('style')
  })

  afterEach(() => {
    stopMobileKeyboardInsets()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('normalizes keyboard height and animation duration', () => {
    expect(normalizeKeyboardHeight(240)).toBe(240)
    expect(normalizeKeyboardHeight(0)).toBe(0)
    expect(normalizeKeyboardHeight(-10)).toBe(0)
    expect(normalizeKeyboardHeight(Number.NaN)).toBe(0)
    expect(keyboardAnimationDurationMs({ duration: 0.25 })).toBe(250)
    expect(keyboardAnimationDurationMs({ duration: 260 })).toBe(260)
    expect(keyboardAnimationDurationMs(undefined)).toBe(220)
  })

  it('calculates keyboard height from the visual viewport bottom inset', () => {
    vi.stubGlobal('innerHeight', 900)

    expect(visualViewportKeyboardHeight({ height: 600, offsetTop: 0 })).toBe(300)
    expect(visualViewportKeyboardHeight({ height: 580.4, offsetTop: 19.4 })).toBe(300)
    expect(visualViewportKeyboardHeight({ height: 899.5, offsetTop: 0 })).toBe(0)
  })

  it('updates canonical root variables from one shared listener path', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))

    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 312, duration: 0.18 })
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      visible: true,
      height: 312,
      animationDurationMs: 180,
    }))
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('312px')
    expect(document.documentElement.style.getPropertyValue('--mobile-visible-bottom-inset')).toBe('312px')
    expect(document.documentElement.style.getPropertyValue('--mobile-keyboard-transition-duration')).toBe('180ms')

    keyboardMock.listeners.get('keyboardWillHide')?.({})
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0, animationDurationMs: 220 }))
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px')
    expect(document.documentElement.style.getPropertyValue('--mobile-keyboard-transition-duration')).toBe('220ms')

    keyboardMock.listeners.get('keyboardDidHide')?.({})
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0 }))

    dispose()
  })

  it('ignores immediate native keyboard hide events while a text entry still has focus', async () => {
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))

    const input = document.createElement('textarea')
    input.dataset.inputKind = 'chatComposer'
    document.body.append(input)

    fireEvent.focusIn(input)
    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 312, duration: 0.18 })
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      visible: true,
      height: 312,
      inputKind: 'chatComposer',
    }))

    keyboardMock.listeners.get('keyboardWillHide')?.({})
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: true, height: 312 }))

    now += 1_201
    keyboardMock.listeners.get('keyboardDidHide')?.({})
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0 }))

    dispose()
  })

  it('applies native keyboard hide after focus has already moved to body', async () => {
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))

    const input = document.createElement('textarea')
    input.dataset.inputKind = 'chatComposer'
    document.body.append(input)

    input.focus()
    fireEvent.focusIn(input)
    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 312, duration: 0.18 })
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      visible: true,
      height: 312,
      inputKind: 'chatComposer',
    }))

    input.blur()
    fireEvent.focusOut(input)
    expect(document.activeElement).toBe(document.body)

    now += 100
    keyboardMock.listeners.get('keyboardDidHide')?.({})
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0 }))

    dispose()
  })

  it('does not register duplicate keyboard listeners for multiple consumers', async () => {
    const firstDispose = startMobileKeyboardInsets({ force: true })
    const secondDispose = startMobileKeyboardInsets({ force: true })

    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))

    firstDispose()
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px')
    secondDispose()
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('')
  })

  it('does not rerender hook consumers for native keyboard events', async () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    let renderCount = 0
    function Harness() {
      renderCount += 1
      const snapshot = useMobileKeyboardInsets()
      return createElement('output', { 'aria-label': 'keyboard height' }, String(snapshot.height))
    }

    render(createElement(Harness))
    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))

    expect(renderCount).toBe(1)
    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 312, duration: 0.18 })

    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: true, height: 312 }))
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('312px')
    expect(screen.getByLabelText('keyboard height')).toHaveTextContent('0')
    expect(renderCount).toBe(1)
  })

  it('treats zero-height hardware or floating keyboard events as non-occluding', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.listeners.has('keyboardWillShow')).toBe(true))

    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 0, duration: 0.2 })
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0 }))
    expect(document.documentElement.style.getPropertyValue('--mobile-visible-bottom-inset')).toBe('0px')

    dispose()
  })

  it('tracks visual viewport movement as immediate keyboard inset updates', async () => {
    const { listeners, viewport } = visualViewportFixture()
    const dispose = startMobileKeyboardInsets({ force: true })
    const input = document.createElement('textarea')
    input.dataset.inputKind = 'chatComposer'
    document.body.append(input)

    fireEvent.focusIn(input)
    viewport.height = 580
    listeners.get('resize')?.forEach((listener) => listener(new Event('resize')))

    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      visible: true,
      height: 320,
      animationDurationMs: 0,
      inputKind: 'chatComposer',
    }))
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('320px')
    expect(document.documentElement.style.getPropertyValue('--mobile-keyboard-transition-duration')).toBe('0ms')

    viewport.height = 900
    listeners.get('scroll')?.forEach((listener) => listener(new Event('scroll')))
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({ visible: false, height: 0 }))

    dispose()
  })

  it('tracks focused input kind and scrolls focused controls into view', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    const scrollIntoView = vi.fn()
    const container = document.createElement('div')
    container.className = 'screen-scroll-form'
    container.style.overflowY = 'auto'
    const input = document.createElement('input')
    input.dataset.inputKind = 'objectSearch'
    input.scrollIntoView = scrollIntoView
    container.append(input)
    document.body.append(container)

    fireEvent.focusIn(input)

    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      focusedElement: input,
      inputKind: 'objectSearch',
    }))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' }))

    dispose()
  })

  it('reveals the focused text field again once the keyboard has appeared over it', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.listeners.has('keyboardWillShow')).toBe(true))
    const scrollIntoView = vi.fn()
    const container = document.createElement('div')
    container.className = 'screen-scroll-form'
    container.style.overflowY = 'auto'
    const input = document.createElement('input')
    input.scrollIntoView = scrollIntoView
    container.append(input)
    document.body.append(container)

    fireEvent.focusIn(input)
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1))
    keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 312, duration: 0.18 })
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2))

    container.remove()
    dispose()
  })

  it('does not scroll date picker focus into view or treat it as text entry', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    const scrollIntoView = vi.fn()
    const container = document.createElement('div')
    container.className = 'screen-scroll-form'
    const input = document.createElement('input')
    input.type = 'date'
    input.dataset.inputKind = 'date'
    input.scrollIntoView = scrollIntoView
    container.append(input)
    document.body.append(container)

    fireEvent.focusIn(input)

    expect(isTextEntryElement(input)).toBe(false)
    expect(isMobileTextEntryFocused()).toBe(false)
    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      focusedElement: input,
      inputKind: 'date',
    }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(scrollIntoView).not.toHaveBeenCalled()

    dispose()
  })

  it('does not scroll chat composer into view', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    const scrollIntoView = vi.fn()
    const container = document.createElement('div')
    container.className = 'screen-scroll-chat'
    container.style.overflowY = 'auto'
    const textarea = document.createElement('textarea')
    textarea.dataset.inputKind = 'chatComposer'
    textarea.scrollIntoView = scrollIntoView
    container.append(textarea)
    document.body.append(container)

    fireEvent.focusIn(textarea)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(scrollIntoView).not.toHaveBeenCalled()

    dispose()
  })

  it('ignores visual viewport changes while a date picker is focused', async () => {
    const { listeners, viewport } = visualViewportFixture()
    const dispose = startMobileKeyboardInsets({ force: true })
    const input = document.createElement('input')
    input.type = 'date'
    input.dataset.inputKind = 'date'
    document.body.append(input)

    fireEvent.focusIn(input)
    viewport.height = 580
    listeners.get('resize')?.forEach((listener) => listener(new Event('resize')))

    expect(currentMobileKeyboardState()).toEqual(expect.objectContaining({
      visible: false,
      height: 0,
      inputKind: 'date',
    }))
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px')

    dispose()
  })

  it('detects focused mobile text entry controls', async () => {
    const dispose = startMobileKeyboardInsets({ force: true })
    const textInput = document.createElement('input')
    textInput.type = 'text'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const dateInput = document.createElement('input')
    dateInput.type = 'date'
    const textarea = document.createElement('textarea')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    document.body.append(textInput, checkbox, dateInput, textarea, editable)

    expect(isTextEntryElement(textInput)).toBe(true)
    expect(isTextEntryElement(textarea)).toBe(true)
    expect(isTextEntryElement(editable)).toBe(true)
    expect(isTextEntryElement(checkbox)).toBe(false)
    expect(isTextEntryElement(dateInput)).toBe(false)

    fireEvent.focusIn(textInput)
    expect(isMobileTextEntryFocused()).toBe(true)
    fireEvent.focusOut(textInput)
    fireEvent.focusIn(checkbox)
    expect(isMobileTextEntryFocused()).toBe(false)

    dispose()
  })

  it('keeps mobile text entry active briefly after transient focus loss', async () => {
    vi.useFakeTimers()
    const dispose = startMobileKeyboardInsets({ force: true })
    const textInput = document.createElement('input')
    textInput.type = 'text'
    document.body.append(textInput)

    fireEvent.focusIn(textInput)
    expect(isMobileTextEntryFocused()).toBe(true)

    fireEvent.focusOut(textInput)
    expect(isMobileTextEntryFocused()).toBe(true)

    vi.advanceTimersByTime(2999)
    expect(isMobileTextEntryFocused()).toBe(true)

    vi.advanceTimersByTime(1)
    expect(isMobileTextEntryFocused()).toBe(false)

    dispose()
  })
})
