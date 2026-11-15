import type { ReactNode } from 'react'
import { FieldWrapRow } from './FieldWrapRow'

type FormFieldGridProps = {
  children: ReactNode
  className?: string
}

export function FormFieldGrid({ children, className }: FormFieldGridProps) {
  return (
    <FieldWrapRow className={className}>
      {children}
    </FieldWrapRow>
  )
}
