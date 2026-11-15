import { createRef } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnchoredPopover } from './AnchoredPopover'
import { anchoredPointRect, anchoredPopoverPosition, type AnchoredRect } from './anchoredPopoverPosition'
import { startMobileKeyboardInsets, stopMobileKeyboardInsets } from '../platform/mobileKeyboardInsets'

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

const anchorRect: AnchoredRect = { left: 320, top: 40, width: 80, height: 32, right: 400, bottom: 72 }

describe('anchoredPopoverPosition', () => {
  it('shifts right-edge overflow left only enough to fit', () => {
    expect(anchoredPopoverPosition({
      anchorRect,
      popoverWidth: 180,
      popoverHeight: 90,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })).toMatchObject({ left: 292, top: 76, placement: 'bottom-start' })
  })

  it('shifts left-edge overflow right only enough to fit', () => {
    expect(anchoredPopoverPosition({
      anchorRect: { left: 4, top: 40, width: 80, height: 32, right: 84, bottom: 72 },
      popoverWidth: 180,
      popoverHeight: 90,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })).toMatchObject({ left: 8, top: 76, placement: 'bottom-start' })
  })

  it('flips above when bottom space overflows and above fits better', () => {
    expect(anchoredPopoverPosition({
      anchorRect: { left: 120, top: 260, width: 80, height: 32, right: 200, bottom: 292 },
      popoverWidth: 160,
      popoverHeight: 140,
      viewportWidth: 480,
      viewportHeight: 320,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })).toMatchObject({ left: 120, top: 116, placement: 'top-start' })
  })

  it('clamps very tall content to available height', () => {
    const position = anchoredPopoverPosition({
      anchorRect,
      popoverWidth: 160,
      popoverHeight: 900,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })

    expect(position.placement).toBe('bottom-start')
    expect(position.maxHeight).toBe(276)
    expect(position.top).toBe(76)
  })

  it('clamps very wide content to the viewport instead of pinning unnecessarily', () => {
    const position = anchoredPopoverPosition({
      anchorRect,
      popoverWidth: 900,
      popoverHeight: 90,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })

    expect(position.left).toBe(8)
    expect(position.maxWidth).toBe(464)
  })

  it('places point anchors as stable context menus', () => {
    expect(anchoredPopoverPosition({
      anchorRect: anchoredPointRect(460, 340),
      popoverWidth: 120,
      popoverHeight: 80,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-start',
    })).toMatchObject({ left: 352, top: 256, placement: 'top-start' })
  })

  it('preserves center alignment until viewport clamping is required', () => {
    expect(anchoredPopoverPosition({
      anchorRect: { left: 180, top: 40, width: 80, height: 32, right: 260, bottom: 72 },
      popoverWidth: 160,
      popoverHeight: 90,
      viewportWidth: 480,
      viewportHeight: 360,
      margin: 8,
      preferredPlacement: 'bottom-center',
    })).toMatchObject({ left: 140, top: 76, placement: 'bottom-center' })
  })
})

describe('AnchoredPopover', () => {
  const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
  let resizeCallbacks: ResizeObserverCallback[] = []

  class ResizeObserverTestDouble {
    private callback: ResizeObserverCallback

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      resizeCallbacks.push(callback)
    }

    observe() {}
    unobserve() {}
    disconnect() {}
  }

  afterEach(() => {
    cleanup()
    stopMobileKeyboardInsets()
    keyboardMock.listeners.clear()
    keyboardMock.addListener.mockClear()
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
    resizeCallbacks = []
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('renders into the closest app shell', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 360)
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    const anchor = document.createElement('button')
    appShell.append(anchor)
    document.body.append(appShell)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 50, 80, 24))
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      if (this === anchor) return new DOMRect(40, 50, 80, 24)
      return new DOMRect(0, 0, 120, 80)
    }

    render(
      <AnchoredPopover anchorRef={{ current: anchor }} data-testid="popover">
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => expect(screen.getByTestId('popover')).toHaveAttribute('data-positioned', 'true'))
    expect(appShell).toContainElement(screen.getByTestId('popover'))
  })

  it('forwards its ref to the rendered popover (the first render portals nothing yet)', async () => {
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)
    const ref = createRef<HTMLDivElement>()

    render(
      <AnchoredPopover ref={ref} anchorRect={{ left: 40, top: 50, width: 80, height: 24, right: 120, bottom: 74 }} portalRootHint={appShell} data-testid="popover">
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => expect(ref.current).toBe(screen.getByTestId('popover')))
  })

  it('hides unpositioned content and marks the final measured position', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 360)
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)

    render(
      <AnchoredPopover
        anchorRect={{ left: 40, top: 50, width: 80, height: 24, right: 120, bottom: 74 }}
        portalRootHint={appShell}
        data-testid="popover"
      >
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => {
      const popover = screen.getByTestId('popover')
      expect(popover).toHaveAttribute('data-positioned', 'true')
      expect(popover).toHaveStyle({ visibility: 'visible' })
      expect(popover).toHaveStyle({ left: '40px', top: '78px' })
    })
  })

  it('supports virtual anchorRect without a DOM anchor', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 360)
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      return new DOMRect(0, 0, 120, 80)
    }

    render(
      <AnchoredPopover
        anchorRect={{ left: 40, top: 50, width: 80, height: 24, right: 120, bottom: 74 }}
        portalRootHint={appShell}
        data-testid="popover"
      >
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => {
      expect(screen.getByTestId('popover')).toHaveStyle({ left: '40px', top: '78px' })
    })
  })

  it('repositions when content grows', async () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverTestDouble)
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 220)
    let popoverHeight = 40
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      return new DOMRect(0, 0, 120, popoverHeight)
    }

    render(
      <AnchoredPopover
        anchorRect={{ left: 40, top: 150, width: 80, height: 24, right: 120, bottom: 174 }}
        portalRootHint={appShell}
        data-testid="popover"
      >
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ top: '106px' }))
    popoverHeight = 90
    act(() => {
      resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver))
    })
    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ top: '56px' }))
  })

  it('repositions when the viewport shrinks', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 360)
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      return new DOMRect(0, 0, 160, 80)
    }

    render(
      <AnchoredPopover
        anchorRect={{ left: 300, top: 40, width: 80, height: 24, right: 380, bottom: 64 }}
        portalRootHint={appShell}
        data-testid="popover"
      >
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ left: '300px' }))
    vi.stubGlobal('innerWidth', 340)
    act(() => window.dispatchEvent(new Event('resize')))
    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ left: '172px' }))
  })

  it('repositions when the page scrolls', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 360)
    let top = 50
    const anchor = document.createElement('button')
    document.body.append(anchor)
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      if (this === anchor) return new DOMRect(40, top, 80, 24)
      return new DOMRect(0, 0, 120, 80)
    }

    render(
      <AnchoredPopover anchorRef={{ current: anchor }} data-testid="popover">
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ top: '78px' }))
    top = 90
    act(() => window.dispatchEvent(new Event('scroll')))
    await waitFor(() => expect(screen.getByTestId('popover')).toHaveStyle({ top: '118px' }))
  })

  it('flips above the caret when the iOS soft keyboard covers the bottom placement', async () => {
    vi.stubGlobal('innerWidth', 480)
    vi.stubGlobal('innerHeight', 600)
    const appShell = document.createElement('div')
    appShell.className = 'app-shell'
    document.body.append(appShell)
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      return new DOMRect(0, 0, 120, 40)
    }

    render(
      <AnchoredPopover
        anchorRect={{ left: 40, top: 250, width: 80, height: 24, right: 120, bottom: 274 }}
        portalRootHint={appShell}
        data-testid="popover"
      >
        Menu
      </AnchoredPopover>,
    )

    await waitFor(() => {
      const popover = screen.getByTestId('popover')
      expect(popover).toHaveAttribute('data-placement', 'bottom-start')
      expect(popover).toHaveStyle({ top: '278px' })
    })

    const dispose = startMobileKeyboardInsets({ force: true })
    await waitFor(() => expect(keyboardMock.addListener).toHaveBeenCalledTimes(3))
    act(() => {
      keyboardMock.listeners.get('keyboardWillShow')?.({ keyboardHeight: 300, duration: 0 })
    })

    await waitFor(() => {
      const popover = screen.getByTestId('popover')
      expect(popover).toHaveAttribute('data-placement', 'top-start')
      expect(popover).toHaveStyle({ top: '206px' })
    })

    dispose()
  })
})

describe('AnchoredPopover onDismiss', () => {
  afterEach(() => cleanup())

  function pointerDown(target: EventTarget) {
    act(() => {
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    })
  }

  function renderWithAnchor(props: Partial<Parameters<typeof AnchoredPopover>[0]> = {}) {
    const anchorRef = createRef<HTMLButtonElement>()
    const ignoreRef = createRef<HTMLDivElement>()
    const onDismiss = vi.fn()
    const view = render(
      <div className="app-shell">
        <button ref={anchorRef} type="button">Anchor</button>
        <div ref={ignoreRef} data-testid="toolbar">Toolbar</div>
        <div data-testid="outside">Outside</div>
        <AnchoredPopover anchorRef={anchorRef} onDismiss={onDismiss} dismissIgnoreRefs={[ignoreRef]} role="menu" aria-label="Menu" {...props}>
          <button type="button">Inside</button>
        </AnchoredPopover>
      </div>,
    )
    return { ...view, onDismiss }
  }

  it('dismisses on Escape and on a pointerdown outside the popover, anchor and ignored elements', async () => {
    const { onDismiss } = renderWithAnchor()
    await screen.findByRole('menu')
    pointerDown(screen.getByRole('button', { name: 'Inside' }))
    pointerDown(screen.getByRole('button', { name: 'Anchor' }))
    pointerDown(screen.getByTestId('toolbar'))
    expect(onDismiss).not.toHaveBeenCalled()
    pointerDown(screen.getByTestId('outside'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('sees outside pointerdowns even when a handler stops propagation (capture phase)', async () => {
    const { onDismiss } = renderWithAnchor()
    await screen.findByRole('menu')
    const outside = screen.getByTestId('outside')
    outside.addEventListener('pointerdown', (event) => event.stopPropagation())
    pointerDown(outside)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('closes only on Escape when outside-pointer dismissal is off', async () => {
    const { onDismiss } = renderWithAnchor({ dismissOnOutsidePointer: false })
    await screen.findByRole('menu')
    pointerDown(screen.getByTestId('outside'))
    expect(onDismiss).not.toHaveBeenCalled()
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('ignores dismissal while exiting', async () => {
    const { onDismiss } = renderWithAnchor({ motionState: 'exiting' })
    await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull())
    pointerDown(screen.getByTestId('outside'))
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onDismiss).not.toHaveBeenCalled()
  })
})
