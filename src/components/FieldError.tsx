import type { ReactNode } from 'react'

/** The validation message under a field (UI-1). Empty messages render nothing. */
export function FieldError({ id, children }: { id?: string; children?: ReactNode }) {
  if (children == null || children === false || children === '') return null
  return <small className="field-error-message" id={id}>{children}</small>
}
