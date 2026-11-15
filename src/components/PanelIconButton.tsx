import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ActionIconButton } from './ActionIconButton'

type PanelIconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'aria-label'> & {
  label: string
  children: ReactNode
}

export function PanelIconButton({ children, className, label, title, ...props }: PanelIconButtonProps) {
  return (
    <ActionIconButton {...props} variant="panel" className={className} label={label} tooltip={title ?? label} instantTooltip>
      {children}
    </ActionIconButton>
  )
}
