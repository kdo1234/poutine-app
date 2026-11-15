import { describe, expect, it } from 'vitest'
import { sharedPanelHeaderOccupiesRow } from './sharedPanelHeaderLayout'

describe('sharedPanelHeaderOccupiesRow', () => {
  it('never draws a row in the native phone header', () => {
    expect(sharedPanelHeaderOccupiesRow('native-phone-hidden', { title: 'T', actions: 'a' })).toBe(false)
  })

  it('counts the title only on the phone web header', () => {
    expect(sharedPanelHeaderOccupiesRow('phone-web', { title: 'T' })).toBe(true)
    expect(sharedPanelHeaderOccupiesRow('desktop', { title: 'T' })).toBe(false)
  })

  it('takes a row for a find bar, a link count or actions, and none for empty slots', () => {
    expect(sharedPanelHeaderOccupiesRow('desktop', { findBar: 'f' })).toBe(true)
    expect(sharedPanelHeaderOccupiesRow('desktop', { linkCount: 2 })).toBe(true)
    expect(sharedPanelHeaderOccupiesRow('desktop', { actions: 'a' })).toBe(true)
    expect(sharedPanelHeaderOccupiesRow('phone-web', {})).toBe(false)
  })
})
