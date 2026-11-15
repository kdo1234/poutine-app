import { createElement, useId } from 'react'
import { FieldError } from './FieldError'

/**
 * A field primitive's `error` prop (A11-14): the message gets an id, the control is
 * `aria-invalid` and names the message in `aria-describedby` (after any description it already
 * had), and `message` is the FieldError to render after the control.
 */
export function useFieldError(error: string | undefined, describedBy: string | undefined, invalid: boolean) {
  const errorId = `${useId()}-error`
  const shown = Boolean(error)
  return {
    invalid: invalid || shown,
    describedBy: [describedBy, shown ? errorId : undefined].filter(Boolean).join(' ') || undefined,
    message: shown ? createElement(FieldError, { id: errorId }, error) : null,
  }
}

/** Submit-time errors move focus to the first invalid field inside `container` (A11-14). */
export function focusFirstInvalidField(container: HTMLElement | null) {
  container?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
}
