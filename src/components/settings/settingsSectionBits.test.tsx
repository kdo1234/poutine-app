import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfigFileProblem, SettingsSectionSaved } from './settingsSectionBits'

describe('settings section bits', () => {
  it('shows a saved status and nothing for an error status', () => {
    const { rerender } = render(<SettingsSectionSaved status={{ kind: 'saved', message: 'Current user saved.' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Current user saved.')
    rerender(<SettingsSectionSaved status={{ kind: 'error', message: 'Choose a person from this vault.' }} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows a config file problem with Open file and Reload', () => {
    const onOpenFile = vi.fn()
    const onReload = vi.fn()
    render(<ConfigFileProblem problem={{ path: 'settings.yaml', message: 'Could not read settings.yaml' }} title="settings.yaml" onOpenFile={onOpenFile} onReload={onReload} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Could not read settings.yaml')
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(onOpenFile).toHaveBeenCalledWith('settings.yaml', 'settings.yaml')
    expect(onReload).toHaveBeenCalledTimes(1)
  })
})
