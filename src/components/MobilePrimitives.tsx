import {
  useState,
  useRef,
  type ComponentProps,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { cx } from '../app/uiText'
import { playHaptic } from '../platform/haptics'
import { ActionIconButton, type ActionIconButtonVariant } from './ActionIconButton'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { useMotionPresenceValue } from './motionHooks'
import { ObjectReferenceField } from './ObjectReferenceControls'
import { ActionMenu } from './ActionMenu'

type TouchActionButtonProps = Omit<ComponentProps<typeof ActionIconButton>, 'variant'> & {
  variant?: ActionIconButtonVariant
}

export function TouchActionButton({ className, variant = 'toolbar', ...props }: TouchActionButtonProps) {
  return <ActionIconButton {...props} variant={variant} className={cx('touch-action-button', className)} />
}

export type LongPressMenuPosition = {
  x: number
  y: number
}

export type LongPressMenuProps = {
  children: ReactNode
  menu: ReactNode | ((position: LongPressMenuPosition, close: () => void) => ReactNode)
  delayMs?: number
  disabled?: boolean
  className?: string
  menuClassName?: string
  onOpen?: (position: LongPressMenuPosition) => void
  onClose?: () => void
}

export function LongPressMenu({
  children,
  menu,
  delayMs = 500,
  disabled = false,
  className,
  menuClassName,
  onOpen,
  onClose,
}: LongPressMenuProps) {
  const timerRef = useRef<number | null>(null)
  const [position, setPosition] = useState<LongPressMenuPosition | null>(null)
  const positionPresence = useMotionPresenceValue(position)

  function clearLongPressTimer() {
    if (timerRef.current === null) return
    window.clearTimeout(timerRef.current)
    timerRef.current = null
  }

  function dismissMenu() {
    setPosition(null)
    onClose?.()
  }

  function open(nextPosition: LongPressMenuPosition) {
    clearLongPressTimer()
    playHaptic('selection')
    setPosition(nextPosition)
    onOpen?.(nextPosition)
  }

  function scheduleLongPress(event: PointerEvent<HTMLDivElement>) {
    if (disabled) return
    const nextPosition = { x: event.clientX, y: event.clientY }
    clearLongPressTimer()
    timerRef.current = window.setTimeout(() => open(nextPosition), delayMs)
  }

  return (
    <>
      <div
        className={cx('long-press-menu-anchor', className)}
        onPointerDown={scheduleLongPress}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onContextMenu={(event) => {
          if (disabled) return
          event.preventDefault()
          open({ x: event.clientX, y: event.clientY })
        }}
      >
        {children}
      </div>
      {positionPresence.present ? (
        <ActionMenu
          className={cx('chat-context-menu long-press-menu', menuClassName)}
          anchorRect={anchoredPointRect(positionPresence.present.x, positionPresence.present.y)}
          placement="bottom-start"
          offset={0}
          motionState={positionPresence.state}
          onDismiss={dismissMenu}
          onClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {typeof menu === 'function' ? menu(positionPresence.present, dismissMenu) : menu}
        </ActionMenu>
      ) : null}
    </>
  )
}

export function MobileReferenceInput(props: ComponentProps<typeof ObjectReferenceField>) {
  return <ObjectReferenceField {...props} />
}

export type KeyboardAvoidingPanelMode = 'form' | 'chat' | 'editor' | 'tool'

export function KeyboardAvoidingPanel({
  children,
  className,
  mode = 'form',
}: {
  children: ReactNode
  className?: string
  mode?: KeyboardAvoidingPanelMode
}) {
  return (
    <div className={cx('keyboard-avoiding-panel', `keyboard-avoiding-panel-${mode}`, className)} data-keyboard-mode={mode}>
      {children}
    </div>
  )
}

export function PhoneScreenShell({
  title,
  children,
  actions,
  className,
  onBack,
}: {
  title: ReactNode
  children: ReactNode
  actions?: ReactNode
  className?: string
  onBack?: () => void
}) {
  return (
    <section className={cx('phone-navigation-shell', className)} aria-label={typeof title === 'string' ? title : 'Phone navigation'}>
      <header className="phone-navigation-header">
        {onBack ? <button type="button" className="button-base button-icon-action phone-navigation-back" aria-label="Back" onClick={onBack}>‹</button> : null}
        <h1>{title}</h1>
        {actions ? <div className="phone-navigation-actions">{actions}</div> : null}
      </header>
      <div className="phone-navigation-body">{children}</div>
    </section>
  )
}

export function TabletPanelShell({
  primary,
  secondary,
  className,
}: {
  primary: ReactNode
  secondary?: ReactNode
  className?: string
}) {
  return (
    <section className={cx('tablet-panel-shell', secondary && 'has-secondary-panel', className)} aria-label="Tablet panels">
      <div className="tablet-panel-primary">{primary}</div>
      {secondary ? <aside className="tablet-panel-secondary">{secondary}</aside> : null}
    </section>
  )
}

type PencilPageCanvasTool = 'pen' | 'highlighter' | 'eraser' | 'selection'

export type PencilPageCanvasProps = {
  label?: string
  width?: number
  height?: number
  tool?: PencilPageCanvasTool
  disabled?: boolean
  className?: string
  children?: ReactNode
  onPointerDown?: (event: PointerEvent<HTMLCanvasElement>) => void
  onPointerMove?: (event: PointerEvent<HTMLCanvasElement>) => void
  onPointerUp?: (event: PointerEvent<HTMLCanvasElement>) => void
}

export function PencilPageCanvas({
  label = 'Page canvas',
  width = 800,
  height = 600,
  tool = 'pen',
  disabled = false,
  className,
  children,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: PencilPageCanvasProps) {
  return (
    <div className={cx('pencil-page-canvas-shell', disabled && 'is-disabled', className)} data-tool={tool}>
      <canvas
        aria-label={label}
        className="pencil-page-canvas"
        data-tool={tool}
        data-disabled={disabled ? 'true' : undefined}
        height={height}
        width={width}
        onPointerDown={disabled ? undefined : onPointerDown}
        onPointerMove={disabled ? undefined : onPointerMove}
        onPointerUp={disabled ? undefined : onPointerUp}
      />
      {children ? <div className="pencil-page-canvas-overlay">{children}</div> : null}
    </div>
  )
}

export { PaperRowEditor,    } from './PaperRowEditor'

type HandwritingRecognitionState = 'idle' | 'recognizing' | 'recognized' | 'error'
type HandwritingRecognitionPhase = 'htrWait' | 'htr' | 'normWait' | 'norm'

export type HandwritingRecognitionStatusProps = {
  state: HandwritingRecognitionState
  phase?: HandwritingRecognitionPhase
  error?: string
  className?: string
}

export function HandwritingRecognitionStatus({ state, phase, error, className }: HandwritingRecognitionStatusProps) {
  const text =
    state === 'recognizing'
      ? phase === 'normWait' ? 'Norm wait'
        : phase === 'norm' ? 'Norm'
          : phase === 'htrWait' ? 'HTR wait'
            : 'HTR'
      : state === 'recognized'
        ? 'Handwriting recognized'
        : state === 'error'
          ? error || 'Handwriting recognition failed'
          : 'Handwriting idle'

  return (
    <span className={cx('handwriting-recognition-status', `is-${state}`, className)} role={state === 'error' ? 'alert' : 'status'}>
      {text}
    </span>
  )
}
