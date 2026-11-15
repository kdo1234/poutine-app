import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSectionFilter } from './SettingsSectionFilter'

function renderFilter() {
  render(
    <SettingsSectionFilter>
      <section className="settings-section" data-testid="dates"><h2>Dates</h2><label>Week starts on<select><option>Monday</option></select></label></section>
      <section className="settings-section" data-testid="backups"><h2>Backups</h2><input aria-label="Backup password (optional)" /></section>
    </SettingsSectionFilter>,
  )
}

describe('SettingsGroup in the filter', () => {
  it('hides a group heading while none of its sections is shown', () => {
    render(
      <SettingsSectionFilter>
        <SettingsGroup title="Time"><section className="settings-section"><h2>Dates</h2></section></SettingsGroup>
        <SettingsGroup title="Data"><section className="settings-section"><h2>Backups</h2></section></SettingsGroup>
      </SettingsSectionFilter>,
    )
    expect(screen.getByRole('group', { name: 'Time' })).toBeVisible()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'backups' } })
    expect(screen.getByRole('group', { name: 'Data' })).not.toHaveAttribute('hidden')
    expect(screen.queryByRole('group', { name: 'Time' })).toBeNull()
  })
})

describe('SettingsSectionFilter', () => {
  it('shows every section until a search is typed, then only sections that match every word', () => {
    renderFilter()
    expect(screen.getByTestId('dates')).not.toHaveAttribute('hidden')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value: 'week starts' } })
    expect(screen.getByTestId('dates')).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('backups')).toHaveAttribute('hidden')
  })

  it('finds a setting by its control label and says so when nothing matches', () => {
    renderFilter()
    const field = screen.getByRole('searchbox', { name: 'Search settings' })
    fireEvent.change(field, { target: { value: 'password' } })
    expect(screen.getByTestId('backups')).not.toHaveAttribute('hidden')
    expect(screen.getByTestId('dates')).toHaveAttribute('hidden')
    fireEvent.change(field, { target: { value: 'zzz' } })
    expect(screen.getByRole('status')).toHaveTextContent('No setting matches "zzz".')
    expect(screen.getByRole('status')).toHaveClass('inline-notice')
    fireEvent.change(field, { target: { value: '' } })
    expect(screen.getByTestId('dates')).not.toHaveAttribute('hidden')
  })
})
