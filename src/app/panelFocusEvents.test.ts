import { describe, expect, it, vi } from 'vitest'
import {
  focusPanelOnPointerDown,
  isTextEntryActivationTarget,
  shouldFocusPanelOnPointerDown,
  textEntryDescendantForActivationTarget,
} from './panelFocusEvents'

describe('panelFocusEvents', () => {
  it('treats object input chrome as text-entry activation', () => {
    document.body.innerHTML = `
      <span class="dictatable-control schema-icon-control">
        <span class="schema-control-icon">#</span>
        <input type="text" aria-label="Name" />
      </span>
    `
    const icon = document.querySelector('.schema-control-icon') as HTMLElement
    const input = document.querySelector('input') as HTMLInputElement

    expect(textEntryDescendantForActivationTarget(icon)).toBe(input)
    expect(isTextEntryActivationTarget(icon)).toBe(true)
    expect(shouldFocusPanelOnPointerDown(icon)).toBe(false)
  })

  it('focuses the descendant object input instead of only activating the panel', () => {
    document.body.innerHTML = `
      <span class="dictatable-control schema-icon-control">
        <span class="schema-control-icon">#</span>
        <input type="text" aria-label="Name" />
      </span>
    `
    const icon = document.querySelector('.schema-control-icon') as HTMLElement
    const input = document.querySelector('input') as HTMLInputElement
    const focusPanel = vi.fn()

    focusPanelOnPointerDown({ target: icon } as never, focusPanel)

    expect(focusPanel).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
  })

  it('lets direct text input taps use native focus instead of forcing focus on pointerdown', () => {
    const input = document.createElement('textarea')
    const focusSpy = vi.spyOn(input, 'focus')
    const focusPanel = vi.fn()
    document.body.append(input)

    expect(isTextEntryActivationTarget(input)).toBe(true)
    expect(shouldFocusPanelOnPointerDown(input)).toBe(false)

    focusPanelOnPointerDown({ target: input } as never, focusPanel)

    expect(focusPanel).not.toHaveBeenCalled()
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('does not steal focus from buttons inside object input chrome', () => {
    document.body.innerHTML = `
      <span class="dictatable-control schema-icon-control">
        <input type="text" aria-label="Name" />
        <button type="button">Dictate Name</button>
      </span>
    `
    const button = document.querySelector('button') as HTMLButtonElement

    expect(isTextEntryActivationTarget(button)).toBe(false)
    expect(textEntryDescendantForActivationTarget(button)).toBeNull()
  })

  it('treats the markdown editor wrapper as text-entry activation', () => {
    document.body.innerHTML = `
      <div class="markdown-body-editor" data-input-kind="markdownBody">
        <div class="markdown-body-content" contenteditable="true">Note body</div>
      </div>
    `
    const wrapper = document.querySelector('.markdown-body-editor') as HTMLElement
    const editable = document.querySelector('[contenteditable="true"]') as HTMLElement
    const focusPanel = vi.fn()

    expect(textEntryDescendantForActivationTarget(wrapper)).toBe(editable)
    expect(shouldFocusPanelOnPointerDown(wrapper)).toBe(false)

    focusPanelOnPointerDown({ target: wrapper } as never, focusPanel)

    expect(focusPanel).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(editable)
  })

  it('still activates the panel for ordinary non-input panel chrome', () => {
    const div = document.createElement('div')
    const focusPanel = vi.fn()

    expect(shouldFocusPanelOnPointerDown(div)).toBe(true)
    focusPanelOnPointerDown({ target: div } as never, focusPanel)

    expect(focusPanel).toHaveBeenCalledTimes(1)
  })
})
