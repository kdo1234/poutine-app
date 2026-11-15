import { type ReactNode } from 'react'
import { type ObjectHeaderMode } from '../app/platformPolicy'

export type SharedPanelHeaderSlots = {
  /** Web iPhone nav title. Desktop does not draw it. */
  title?: string
  findBar?: ReactNode
  /** Link count. It sits in the header row, never over the body. */
  linkCount?: ReactNode
  /** The More actions ("...") trigger. */
  actions?: ReactNode
}

/** Whether the header takes a grid row. The native anchor is zero-height, so it does not. */
export function sharedPanelHeaderOccupiesRow(mode: ObjectHeaderMode, slots: SharedPanelHeaderSlots): boolean {
  if (mode === 'native-phone-hidden') return false
  if (mode === 'phone-web') return Boolean(slots.title || slots.findBar || slots.linkCount || slots.actions)
  return Boolean(slots.findBar || slots.linkCount || slots.actions)
}
