import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDeviceClass, setDeviceClass } from '../app/deviceClass'
import { formatHourOfDay } from '../domain/dateDisplay'
import { ollamaShareNonLoopbackReason } from '../domain/ollamaShare'
import { settingEntry, settingsSections } from '../domain/settings/settingsTable'
import { noticeTimeoutSeconds, resetNoticeTimeoutStoreForTests } from '../services/noticeTimeoutStore'
import { settingStore } from '../services/settingStore'
import { installSettingsPlatform } from '../test/settingsPlatform'
import { SettingsSectionFilter } from './SettingsSectionFilter'
import { TableSettingsSection, type ShellSettingBindings } from './TableSettingsSection'

const drawnControls = new Set(['toggle', 'radio', 'select', 'range'])

function bindings(): ShellSettingBindings {
  return {
    theme: { value: 'dark', onSelect: vi.fn() },
    layoutDensity: { value: 'dense', onSelect: vi.fn() },
    fontScalePercent: { value: 0, onSelect: vi.fn() },
  }
}

afterEach(() => {
  resetNoticeTimeoutStoreForTests()
})

describe('TableSettingsSection', () => {
  it('draws the theme radio with the same accessible names', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<TableSettingsSection id="theme" bindings={{ theme: { value: 'dark', onSelect } }} />)
    expect(screen.getByRole('radiogroup', { name: 'Appearance theme' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'System mode' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Dark mode' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Light mode' })).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'Light mode' }))
    expect(onSelect).toHaveBeenCalledWith('light')
  })

  it('draws density with Dense, Medium and Comfy', () => {
    render(<TableSettingsSection id="density" bindings={bindings()} />)
    expect(screen.getByRole('radio', { name: 'Dense' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Comfy' })).toBeInTheDocument()
  })

  it('the text size range clamps and resets', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<TableSettingsSection id="textSize" bindings={{ fontScalePercent: { value: 0, onSelect } }} />)
    const input = screen.getByRole('textbox', { name: 'Text size offset percent' })
    await user.clear(input)
    await user.type(input, '99')
    expect(onSelect).toHaveBeenCalledWith(50)
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(onSelect).toHaveBeenCalledWith(0)
    await user.clear(input)
    await user.type(input, '-99')
    expect(onSelect).toHaveBeenCalledWith(-30)
  })

  it('undo notices set the stored setting', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    render(<TableSettingsSection id="undoNotices" />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    await user.click(screen.getByRole('radio', { name: '20 seconds' }))
    expect(noticeTimeoutSeconds()).toBe(20)
  })

  it('dates and learn marks the default hour', () => {
    render(<TableSettingsSection id="datesAndLearn" />)
    expect(screen.getByRole('combobox', { name: 'Next day starts at' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: `${formatHourOfDay(4)} (default)` })).toBeInTheDocument()
  })

  it('the Ollama share toggle is off by default and saves the switch', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    render(<TableSettingsSection id="ollamaShare" />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    const toggle = screen.getByRole('checkbox', { name: 'Share this Mac\'s Ollama models with paired devices' })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(settingEntry('ollamaShareEnabled').writer).toBe('renderer')
  })

  it('the Ollama share row says what is shared, or why an address off this Mac is not', async () => {
    const user = userEvent.setup()
    installSettingsPlatform()
    render(<TableSettingsSection id="ollamaShare" />)
    act(() => { void settingStore('ollamaShareEnabled').set(false); void settingStore('ollamaBaseUrl').set('http://localhost:11434') })
        expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Share this Mac\'s Ollama models with paired devices' }))
    expect((await screen.findByRole('status')).textContent).toBe('Sharing the Ollama on port 11434 with paired devices.')
    act(() => { void settingStore('ollamaBaseUrl').set('http://192.168.1.20:11434') })
    expect((await screen.findByRole('alert')).textContent).toBe(ollamaShareNonLoopbackReason)
  })

  it('a shellState setting without a binding throws', () => {
    expect(() => render(<TableSettingsSection id="theme" />)).toThrow(/held by the app shell/)
  })

  it('every section in the table draws', () => {
    const previous = getDeviceClass()
    setDeviceClass('iphone')
    try {
      expect(getDeviceClass()).toBe('iphone')
      for (const section of settingsSections) {
        const view = render(<TableSettingsSection id={section.id} bindings={bindings()} />)
        expect(screen.getByRole('heading', { level: 2, name: section.title })).toBeInTheDocument()
        view.unmount()
      }
    } finally {
      setDeviceClass(previous)
    }
  })

  it('each section sits in a settings-section element', async () => {
    const user = userEvent.setup()
    render(
      <SettingsSectionFilter>
        {settingsSections.map((section) => <TableSettingsSection key={section.id} id={section.id} bindings={bindings()} />)}
      </SettingsSectionFilter>,
    )
    await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'density')
    expect(screen.getByRole('heading', { level: 2, name: 'Density' })).toBeInTheDocument()
    for (const section of settingsSections) {
      if (section.id === 'density') continue
      expect(screen.queryByRole('heading', { level: 2, name: section.title })).toBeNull()
    }
  })

  it('every table-drawn section uses a drawn control', () => {
    for (const section of settingsSections) {
      for (const key of section.keys) expect(drawnControls.has(String(settingEntry(key).ui.control))).toBe(true)
    }
  })
})
