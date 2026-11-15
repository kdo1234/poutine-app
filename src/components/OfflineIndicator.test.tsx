import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { offlineIndicatorDetail } from '../domain/appNotices'
import { reportOsReachability, resetReachabilityForTests } from '../domain/networkReachability'
import { OfflineIndicator } from './OfflineIndicator'

afterEach(() => {
  resetReachabilityForTests()
})

describe('OfflineIndicator (D2)', () => {
  it('shows "Offline" with its explanation only while the device is offline', () => {
    const { container } = render(<OfflineIndicator />)
    expect(container).toBeEmptyDOMElement()
    act(() => reportOsReachability('offline'))
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Offline')
    expect(status.getAttribute('data-tooltip')).toBe(offlineIndicatorDetail)
    act(() => reportOsReachability('online'))
    expect(container).toBeEmptyDOMElement()
  })
})
