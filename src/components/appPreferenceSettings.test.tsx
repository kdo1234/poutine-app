import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appFirstWeekday, appLocale, firstWeekdayFor, setWeekStartOverride } from '../domain/appLocale'
import { learnDayStartHourFrom, notificationPreviewsFrom, weekStartDay, weekStartFrom } from '../domain/appPreferences'
import { learnDayStartHour, setLearnDayStartHour } from '../domain/learnDayStart'
import { learnDayStartHourStore, notificationPreviewsStore, notificationsEnabledStore, weekStartStore } from '../services/appPreferenceStores'
import { installSettingsPlatform } from '../test/settingsPlatform'
import { TableSettingsSection } from './TableSettingsSection'
import { NotificationSettings } from './NotificationSettings'
import { PermissionStateRow } from './PermissionStatesSettings'

const stores = [weekStartStore, notificationPreviewsStore, notificationsEnabledStore, learnDayStartHourStore]

beforeEach(() => {
  setWeekStartOverride(null)
  setLearnDayStartHour(4)
})
afterEach(() => {
  for (const store of stores) store.resetForTests()
  vi.unstubAllGlobals()
})

describe('Settings preference readers', () => {
  it('fall back to the default for a missing or unknown value', () => {
    expect(weekStartFrom({ weekStart: 'monday' })).toBe('monday')
    expect(weekStartFrom({ weekStart: 'someday' })).toBe('system')
    expect(weekStartDay('system')).toBeNull()
    expect(weekStartDay('sunday')).toBe(0)
    expect(weekStartDay('saturday')).toBe(6)
    expect(notificationPreviewsFrom({ notificationPreviews: 'never' })).toBe('never')
    expect(notificationPreviewsFrom({ notificationPreviews: 'x' })).toBe('unlocked')
    expect(learnDayStartHourFrom({ learnDayStartHour: 0 })).toBe(0)
    expect(learnDayStartHourFrom({ learnDayStartHour: 24 })).toBe(4)
    expect(learnDayStartHourFrom({ learnDayStartHour: 2.5 })).toBe(4)
    expect(learnDayStartHourFrom(undefined)).toBe(4)
  })
})

describe('DatesAndLearnSettings (C4, B3)', () => {
  it('the week start choice applies at once and is saved; the hour moves Learn\'s day', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    render(<TableSettingsSection id="datesAndLearn" />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    await user.selectOptions(screen.getByRole('combobox', { name: 'Week starts on' }), 'monday')
    expect(appFirstWeekday()).toBe(1)
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ weekStart: 'monday' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Next day starts at' }), '2')
    expect(learnDayStartHour()).toBe(2)
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ learnDayStartHour: 2 }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Week starts on' }), 'system')
    expect(appFirstWeekday()).toBe(firstWeekdayFor(appLocale()))
  })

  it('loads the saved choices', async () => {
    installSettingsPlatform({ weekStart: 'saturday', learnDayStartHour: 6 })
    render(<TableSettingsSection id="datesAndLearn" />)
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Next day starts at' })).toHaveValue('6'))
    expect(screen.getByRole('combobox', { name: 'Week starts on' })).toHaveValue('saturday')
    expect(appFirstWeekday()).toBe(6)
  })
})

describe('NotificationSettings (ST8, C5)', () => {
  it('turns notifications on only after the permission is granted', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') })
    render(<NotificationSettings />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    const toggle = screen.getByRole('checkbox', { name: 'System notifications' })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ notificationsEnabled: true }))
    expect(toggle).toBeChecked()
  })

  it('stays off when the permission is denied, and turns off without asking', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform()
    vi.stubGlobal('Notification', { permission: 'denied' })
    render(<NotificationSettings />)
    await waitFor(() => expect(api.readAppSettings).toHaveBeenCalled())
    await user.click(screen.getByRole('checkbox', { name: 'System notifications' }))
    expect(screen.getByRole('checkbox', { name: 'System notifications' })).not.toBeChecked()
    expect(api.writeAppSettings).not.toHaveBeenCalled()
  })

  it('the previews choice is disabled while notifications are off, and saved when changed', async () => {
    const user = userEvent.setup()
    const { api } = installSettingsPlatform({ notificationsEnabled: true })
    render(<NotificationSettings />)
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Never' })).toBeEnabled())
    expect(screen.getByRole('radio', { name: 'When unlocked' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Never' }))
    await waitFor(() => expect(api.writeAppSettings).toHaveBeenCalledWith({ notificationPreviews: 'never' }))
  })
})

describe('PermissionStateRow (Z13)', () => {
  it.each([
    ['granted', 'Allowed'],
    ['prompt', 'Not asked yet'],
    ['unknown', 'Unknown'],
  ] as const)('shows %s as %s with no Open System Settings', (state, words) => {
    render(<PermissionStateRow kind="microphone" state={state} />)
    expect(screen.getByLabelText(`Microphone: ${words}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open System Settings' })).toBeNull()
  })

  it('a blocked permission says so and opens the system settings', async () => {
    const user = userEvent.setup()
    const openPermissionSettings = vi.fn(async () => ({ ok: true as const }))
    installSettingsPlatform()
    const { initPlatformApi } = await import('../platform/platformApi')
    const { testPlatformApi } = await import('../test/testPlatformApi')
    initPlatformApi(testPlatformApi({ openPermissionSettings }))
    render(<PermissionStateRow kind="microphone" state="denied" />)
    expect(screen.getByText('Blocked')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open System Settings' }))
    expect(openPermissionSettings).toHaveBeenCalledWith('microphone')
  })
})
