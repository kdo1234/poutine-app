import {
  forwardRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from 'react'
import { cx } from '../app/uiText'
import { useMotionPresence, type MotionPresenceState } from './motionHooks'

export type MotionPopoverProps = HTMLAttributes<HTMLDivElement> & {
  x?: number
  y?: number
  margin?: number
  anchorX?: 'left' | 'center' | 'right'
  portal?: boolean
  portalTarget?: HTMLElement | null
  style?: CSSProperties
  motionState?: MotionPresenceState
}

export const MotionPopover = forwardRef<HTMLDivElement, MotionPopoverProps>(function MotionPopover({
  anchorX: _anchorX,
  className,
  margin: _margin,
  motionState = 'entered',
  portal: _portal,
  portalTarget: _portalTarget,
  style,
  x,
  y,
  ...props
}, ref) {
  void _anchorX
  void _margin
  void _portal
  void _portalTarget
  return (
    <div
      {...props}
      ref={ref}
      className={cx('motion-popover', className)}
      data-motion-state={motionState}
      aria-hidden={motionState === 'exiting' ? true : props['aria-hidden']}
      style={{
        ...(x !== undefined ? { left: x } : {}),
        ...(y !== undefined ? { top: y } : {}),
        ...style,
      }}
    />
  )
})

export type HeightCollapseProps = {
  open: boolean
  children: ReactNode
  className?: string
  id?: string
  role?: string
  'aria-label'?: string
}

export function HeightCollapse({ open, children, className, ...props }: HeightCollapseProps) {
  const presence = useMotionPresence(open)
  if (!presence.render) return null
  return (
    <div
      {...props}
      className={cx('motion-height-collapse', className)}
      data-motion-state={presence.state}
      aria-hidden={!open}
    >
      <div className="motion-height-collapse-inner">
        {children}
      </div>
    </div>
  )
}
