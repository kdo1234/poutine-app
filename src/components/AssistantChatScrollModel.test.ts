import { afterEach, describe, expect, it, vi } from 'vitest'
import { isChatScrolledToBottom, scrollChatElementToBottom } from './AssistantChatScrollModel'

afterEach(() => { vi.unstubAllGlobals() })

function scrollTarget() {
  const element = document.createElement('div')
  Object.defineProperty(element, 'scrollHeight', { value: 400 })
  element.scrollTo = vi.fn()
  document.body.append(element)
  return element
}

describe('scrollChatElementToBottom', () => {
  it('in the phone/tablet build, skips the scroll while a text field is focused (it would close the keyboard) and still scrolls for a date input', () => {
    vi.stubGlobal('__PLATFORM__', 'mobile')
    const element = scrollTarget()
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    textarea.focus()

    scrollChatElementToBottom(element, 'auto', 'test')
    expect(element.scrollTo).not.toHaveBeenCalled()

    textarea.remove()
    const date = document.createElement('input')
    date.type = 'date'
    document.body.append(date)
    date.focus()

    scrollChatElementToBottom(element, 'auto', 'test')
    expect(element.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'auto' })
    date.remove()
    element.remove()
  })

  it('on the Mac, scrolls while the composer is focused: there is no on-screen keyboard', () => {
    const element = scrollTarget()
    const textarea = document.createElement('textarea')
    document.body.append(textarea)
    textarea.focus()
    scrollChatElementToBottom(element, 'auto', 'test')
    expect(element.scrollTo).toHaveBeenCalledWith({ top: 400, behavior: 'auto' })
    textarea.remove()
    element.remove()
  })
})

describe('isChatScrolledToBottom', () => {
  it('counts within 2px of the bottom as at the bottom', () => {
    const element = document.createElement('div')
    Object.defineProperty(element, 'scrollHeight', { value: 1000 })
    Object.defineProperty(element, 'clientHeight', { value: 300 })
    element.scrollTop = 698
    expect(isChatScrolledToBottom(element)).toBe(true)
    element.scrollTop = 690
    expect(isChatScrolledToBottom(element)).toBe(false)
  })
})
