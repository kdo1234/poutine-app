import type { KeyboardEvent } from 'react'
import { isEnterKey } from '../app/keyboardMatch'

/** Enter commits a one-line field by blurring it; Enter that commits an IME composition does not. */
export function blurInputOnEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (isEnterKey(event)) event.currentTarget.blur()
}
