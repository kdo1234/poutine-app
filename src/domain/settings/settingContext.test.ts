import { describe, expect, it } from 'vitest'
import { defaultSettingContext } from './settingContext'

describe('defaultSettingContext', () => {
  it('is a Mac when the caller does not name a device', () => {
    expect(defaultSettingContext).toEqual({ deviceClass: 'mac' })
  })
})
