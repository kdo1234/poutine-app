import type { CSSProperties, ReactNode } from 'react'

type SidebarSymbolIconProps = {
  symbol: string
  children?: ReactNode
  className?: string
  size?: number
}

function SidebarSymbolIcon({ symbol, children, className = '', size }: SidebarSymbolIconProps) {
  const style: CSSProperties | undefined = size ? { width: size, minWidth: size, height: size } : undefined
  return (
    <span className={`sidebar-symbol-icon ${className}`.trim()} data-symbol={symbol} aria-hidden="true" style={style}>
      {children}
    </span>
  )
}

type SidebarWorkflowIconProps = {
  size?: number
}

export function ComparisonDiamondsIcon({ size = 20 }: SidebarWorkflowIconProps) {
  return (
    <svg
      className="sidebar-workflow-icon sidebar-comparison-diamonds-icon"
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      style={{ width: size, minWidth: size, height: size }}
    >
      <path d="M5.75 4.5 9.25 10 5.75 15.5 2.25 10Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14.25 4.5 17.75 10 14.25 15.5 10.75 10Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function EvalQuestionIcon({ size }: SidebarWorkflowIconProps) {
  return (
    <SidebarSymbolIcon symbol="?" className="sidebar-eval-question-icon" size={size}>
      <span className="sidebar-symbol-mark" data-char="?" />
    </SidebarSymbolIcon>
  )
}

export function CompareVsIcon({ size }: SidebarWorkflowIconProps) {
  return (
    <SidebarSymbolIcon symbol="V" className="sidebar-compare-vs-icon" size={size}>
      <span className="sidebar-symbol-mark" data-char="V" />
    </SidebarSymbolIcon>
  )
}
