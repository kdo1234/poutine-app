import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { RecoveryCenterSettings } from './RecoveryCenterSettings'

describe('RecoveryCenterSettings', () => {
  it('shows the File errors heading and the Actions heading', () => {
    render(<RecoveryCenterSettings recoveryMessage="" onRunCommand={vi.fn()} appNotices={[]} />)
    expect(screen.getByRole('heading', { name: 'File errors', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Actions', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^export diagnostics$/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^export debug log$/i })).not.toBeInTheDocument()
  })
})
