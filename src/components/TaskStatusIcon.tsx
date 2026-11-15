import type { ObjectKind } from '../domain/types'
import { Square, SquareCheck, SquareDot, SquareMinus } from 'lucide-react'
import { resolveStatusKey, statusOptionsOf } from './objectStatusSymbols'

function statusIconComponents(size: number) {
  return {
    Square: <Square size={size} aria-hidden="true" />,
    SquareDot: <SquareDot size={size} aria-hidden="true" />,
    SquareCheck: <SquareCheck size={size} aria-hidden="true" />,
    SquareMinus: <SquareMinus size={size} aria-hidden="true" />,
  }
}

/** An object's status icon (its status field's `statusIcons`). */
export function ObjectStatusIcon({ kind, status = '', size = 14 }: { kind: ObjectKind; status?: string; size?: number }) {
  const statusOptions = statusOptionsOf(kind)
  const icons = statusIconComponents(size)
  if (!statusOptions) return icons.Square
  const iconName = statusOptions[resolveStatusKey(String(status), statusOptions)]?.icon ?? 'Square'
  return (icons as Record<string, React.ReactNode>)[iconName] ?? icons.Square
}

export function TaskStatusIcon({ status = 'new', size = 14 }: { status?: string; size?: number }) {
  return <ObjectStatusIcon kind="task" status={status} size={size} />
}
