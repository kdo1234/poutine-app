import { afterEach, describe, expect, it, vi } from 'vitest'
import { installInstantTooltips } from './instantTooltips'

describe('installInstantTooltips', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('moves native title tooltips to app-rendered tooltip data on first hover', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.title = 'Open task'
    document.body.append(button)

    button.dispatchEvent(new Event('pointerover', { bubbles: true }))

    expect(button).toHaveAttribute('data-tooltip', 'Open task')
    expect(button).not.toHaveAttribute('title')
    expect(document.querySelector('.app-hover-tooltip')).toHaveTextContent('Open task')
    cleanup()
  })

  it('also activates tooltips on keyboard focus', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.title = 'Open task'
    document.body.append(button)

    button.focus()

    expect(button).toHaveAttribute('data-tooltip', 'Open task')
    expect(button).not.toHaveAttribute('title')
    expect(document.querySelector('.app-hover-tooltip')).toHaveTextContent('Open task')
    cleanup()
  })

  it('shows no tooltip for focus that is not keyboard focus (a menu a click opened focusing its first item)', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.title = 'Link'
    document.body.append(button)
    vi.spyOn(button, 'matches').mockImplementation((selector: string) => selector !== ':focus-visible')

    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    expect(document.querySelector('.app-hover-tooltip')?.textContent ?? '').toBe('')
    cleanup()
  })

  it('renders data-tooltip content in a fixed body layer instead of on the hovered element', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.dataset.tooltip = 'Show ID'
    Object.defineProperty(button, 'getBoundingClientRect', {
      value: () => ({ left: 20, top: 20, right: 60, bottom: 60, width: 40, height: 40, x: 20, y: 20, toJSON: () => ({}) }),
    })
    document.body.append(button)

    button.dispatchEvent(new Event('pointerover', { bubbles: true }))

    const tooltip = document.querySelector<HTMLElement>('.app-hover-tooltip')
    expect(tooltip).toHaveTextContent('Show ID')
    expect(tooltip?.hidden).toBe(false)
    expect(tooltip?.parentElement).toBe(document.body)
    cleanup()
  })

  it('does not show a tooltip for a focused control inside a hidden panel', () => {
    const cleanup = installInstantTooltips(document)
    const panel = document.createElement('div')
    panel.hidden = true
    const button = document.createElement('button')
    button.title = 'Open Riley Example'
    panel.append(button)
    document.body.append(panel)

    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    const tooltip = document.querySelector<HTMLElement>('.app-hover-tooltip')
    expect(tooltip?.hidden).toBe(true)
    expect(tooltip).toHaveTextContent('')
    cleanup()
  })

  it('drops a tooltip when its anchor leaves the document', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.dataset.tooltip = 'Open Riley Example'
    Object.defineProperty(button, 'getBoundingClientRect', {
      value: () => ({ left: 20, top: 20, right: 180, bottom: 44, width: 160, height: 24, x: 20, y: 20, toJSON: () => ({}) }),
    })
    document.body.append(button)
    button.dispatchEvent(new Event('pointerover', { bubbles: true }))
    const tooltip = document.querySelector<HTMLElement>('.app-hover-tooltip')
    expect(tooltip?.hidden).toBe(false)

    button.remove()
    document.dispatchEvent(new Event('scroll'))

    expect(tooltip?.hidden).toBe(true)
    expect(tooltip).toHaveTextContent('')
    cleanup()
  })

  it('drops a tooltip when a laid-out window reports no box for the anchor', () => {
    const cleanup = installInstantTooltips(document)
    const button = document.createElement('button')
    button.dataset.tooltip = 'Open Riley Example'
    let box = { left: 12, top: 12, right: 80, bottom: 32, width: 68, height: 20, x: 12, y: 12, toJSON: () => ({}) }
    Object.defineProperty(button, 'getBoundingClientRect', { value: () => box })
    document.body.append(button)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1024 })
    button.dispatchEvent(new Event('pointerover', { bubbles: true }))
    const tooltip = document.querySelector<HTMLElement>('.app-hover-tooltip')
    expect(tooltip?.hidden).toBe(false)

    box = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }
    document.body.dispatchEvent(new Event('pointermove', { bubbles: true }))

    expect(tooltip?.hidden).toBe(true)
    cleanup()
  })

  it('does not show app tooltips on mobile shells', () => {
    const cleanup = installInstantTooltips(document)
    const shell = document.createElement('div')
    shell.className = 'app-shell'
    shell.dataset.deviceClass = 'ipad'
    const button = document.createElement('button')
    button.dataset.tooltip = 'Show ID'
    shell.append(button)
    document.body.append(shell)

    button.dispatchEvent(new Event('pointerover', { bubbles: true }))
    button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    const tooltip = document.querySelector<HTMLElement>('.app-hover-tooltip')
    expect(tooltip).toHaveTextContent('')
    expect(tooltip?.hidden).toBe(true)
    cleanup()
  })
})
