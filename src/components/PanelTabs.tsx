import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../app/uiText'
import { TextButton } from './TextButton'
import { isTextTruncated } from './textTruncation'

export type PanelTabTriggerProps = {
  /** The tab's element id, derived from its tab id (a panel's `aria-labelledby` names it). */
  id: string
  /** The id of the `role="tabpanel"` this tab shows. */
  controls: string
  active: boolean
  icon: ReactNode
  onClick: () => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  title: ReactNode
  tooltip?: string
}

export function PanelTabTrigger({
  id,
  controls,
  active,
  icon,
  onClick,
  onKeyDown,
  title,
  tooltip,
}: PanelTabTriggerProps) {
  const labelRef = useRef<HTMLSpanElement | null>(null)
  const [activeTooltip, setActiveTooltip] = useState('')

  const updateTooltip = useCallback(() => {
    const label = labelRef.current
    if (!label || !tooltip) {
      setActiveTooltip('')
      return
    }
    const isEllipsized = isTextTruncated(label)
    setActiveTooltip(isEllipsized ? tooltip : '')
  }, [tooltip])

  return (
    <TextButton
      className={cx('button-tab', active && 'button-selected')}
      unwrappedChildren
      role="tab"
      id={id}
      aria-controls={controls}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onKeyDown={onKeyDown}
      onClick={onClick}
      onPointerEnter={updateTooltip}
      onFocus={updateTooltip}
      onPointerLeave={() => setActiveTooltip('')}
      onBlur={() => setActiveTooltip('')}
      data-tooltip={activeTooltip || undefined}
    >
      <span className="workspace-tab-icon" aria-hidden="true">{icon}</span>
      <span className="workspace-tab-label" ref={labelRef}>{title}</span>
    </TextButton>
  )
}

export function PanelTabs({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={className} aria-label="Workspace tabs">{children}</section>
}
