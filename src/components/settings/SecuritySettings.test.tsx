import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LatestAsync } from '../../app/useLatestAsync'
import type { SecurityPostureResult } from '../../platform/hostIntegrationTypes'
import { SecuritySettings } from './SecuritySettings'

const readyNull: LatestAsync<SecurityPostureResult | null> = {
  state: { phase: 'ready', value: null },
  retry: vi.fn(),
  set: vi.fn(),
}

describe('SecuritySettings', () => {
  it('shows the Security heading and the Lock radios', () => {
    render(<SecuritySettings
      mobileBuild={false}
      securityPostureLoad={readyNull}
      showLockControls
      lockTimeout="immediately"
      onLockTimeoutChange={vi.fn()}
    />)
    expect(screen.getByRole('heading', { name: 'Security', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Immediately' })).toBeChecked()
    expect(screen.getByRole('radiogroup', { name: 'Lock' })).toBeInTheDocument()
  })
})
