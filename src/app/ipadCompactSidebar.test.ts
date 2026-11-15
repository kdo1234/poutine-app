import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { isIPadCompactWidth, useIPadCompactSidebar } from './ipadCompactSidebar'
import { layoutBreakpoints } from './layoutBreakpoints'

describe('iPad compact width (Y16: the layout breakpoint owner)', () => {
  it('is compact below the medium breakpoint on iPad only', () => {
    expect(isIPadCompactWidth('ipad', layoutBreakpoints.medium - 1)).toBe(true)
    expect(isIPadCompactWidth('ipad', layoutBreakpoints.medium)).toBe(false)
    expect(isIPadCompactWidth('mac', 320)).toBe(false)
    expect(isIPadCompactWidth('ipad', 0)).toBe(false)
  })

  const startWidth = window.innerWidth
  afterEach(() => { window.innerWidth = startWidth })

  function renderSidebar(width: number) {
    window.innerWidth = width
    return renderHook(() => {
      const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
      return { sidebarCollapsed, ...useIPadCompactSidebar({ deviceClass: 'ipad', sidebarCollapsed, setSidebarCollapsed, navigationKey: '' }) }
    })
  }

  it.each([
    { window: 'compact', width: layoutBreakpoints.medium - 1, whileCompact: true },
    { window: 'regular', width: layoutBreakpoints.medium, whileCompact: false },
  ])('restores the saved sidebar into a $window window and shows it once wide (Y7, SG-I)', ({ width, whileCompact }) => {
    const { result } = renderSidebar(width)
    act(() => result.current.restoreSidebarCollapsed(false))
    expect(result.current.sidebarCollapsed).toBe(whileCompact)

    act(() => {
      window.innerWidth = layoutBreakpoints.medium
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current.compact).toBe(false)
    expect(result.current.sidebarCollapsed).toBe(false)
  })
})
