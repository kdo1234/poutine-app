import { clamp } from '../domain/clamp'
import { rectMetrics } from './rectGeometry'

export type AnchoredPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'bottom-center'
  | 'top-start'
  | 'top-end'
  | 'top-center'
  | 'right-start'
  | 'left-start'

export type AnchoredSizePolicy = 'none' | 'anchor' | 'viewport' | number | { kind: 'anchor-or-number'; value: number }

export type AnchoredRect = {
  left: number
  top: number
  width: number
  height: number
  right?: number
  bottom?: number
}

export type AnchoredPopoverPositionInput = {
  anchorRect: AnchoredRect
  popoverWidth: number
  popoverHeight: number
  viewportWidth: number
  viewportHeight: number
  margin?: number
  offset?: number
  preferredPlacement?: AnchoredPlacement
  fallbackPlacements?: readonly AnchoredPlacement[]
  minWidth?: AnchoredSizePolicy
  maxWidth?: AnchoredSizePolicy
}

export type AnchoredPopoverPosition = {
  left: number
  top: number
  placement: AnchoredPlacement
  availableWidth: number
  availableHeight: number
  minWidth?: number
  maxWidth?: number
  maxHeight: number
}

function rectRight(rect: AnchoredRect) {
  return rect.right ?? rect.left + rect.width
}

function rectBottom(rect: AnchoredRect) {
  return rect.bottom ?? rect.top + rect.height
}



function resolveMinWidth(policy: AnchoredSizePolicy | undefined, anchorWidth: number) {
  if (policy === 'anchor') return anchorWidth
  if (typeof policy === 'number') return policy
  return undefined
}

function resolveMaxWidth(policy: AnchoredSizePolicy | undefined, viewportWidth: number, margin: number, anchorWidth: number) {
  const viewportMax = Math.max(0, viewportWidth - margin * 2)
  if (policy === undefined || policy === 'viewport') return viewportMax
  if (typeof policy === 'number') return Math.min(policy, viewportMax)
  if (typeof policy === 'object' && policy.kind === 'anchor-or-number') {
    return Math.min(Math.max(anchorWidth, policy.value), viewportMax)
  }
  return undefined
}

function xForPlacement(placement: AnchoredPlacement, anchorRect: AnchoredRect, popoverWidth: number, offset: number) {
  const right = rectRight(anchorRect)
  const center = anchorRect.left + anchorRect.width / 2
  if (placement.endsWith('-end')) return right - popoverWidth
  if (placement.endsWith('-center')) return center - popoverWidth / 2
  if (placement === 'right-start') return right + offset
  if (placement === 'left-start') return anchorRect.left - popoverWidth - offset
  return anchorRect.left
}

function yForPlacement(placement: AnchoredPlacement, anchorRect: AnchoredRect, popoverHeight: number, offset: number) {
  if (placement.startsWith('top')) return anchorRect.top - popoverHeight - offset
  if (placement.startsWith('bottom')) return rectBottom(anchorRect) + offset
  return anchorRect.top
}

function verticalSpaceForPlacement(
  placement: AnchoredPlacement,
  anchorRect: AnchoredRect,
  viewportHeight: number,
  margin: number,
  offset: number,
) {
  if (placement.startsWith('top')) return Math.max(0, anchorRect.top - margin - offset)
  if (placement.startsWith('bottom')) return Math.max(0, viewportHeight - rectBottom(anchorRect) - margin - offset)
  return Math.max(0, viewportHeight - margin * 2)
}

function horizontalSpaceForPlacement(
  placement: AnchoredPlacement,
  anchorRect: AnchoredRect,
  viewportWidth: number,
  margin: number,
  offset: number,
) {
  if (placement === 'right-start') return Math.max(0, viewportWidth - rectRight(anchorRect) - margin - offset)
  if (placement === 'left-start') return Math.max(0, anchorRect.left - margin - offset)
  return Math.max(0, viewportWidth - margin * 2)
}

function defaultFallbacks(preferredPlacement: AnchoredPlacement): AnchoredPlacement[] {
  if (preferredPlacement.startsWith('bottom')) {
    return [preferredPlacement, preferredPlacement.replace('bottom', 'top') as AnchoredPlacement]
  }
  if (preferredPlacement.startsWith('top')) {
    return [preferredPlacement, preferredPlacement.replace('top', 'bottom') as AnchoredPlacement]
  }
  if (preferredPlacement === 'right-start') return ['right-start', 'left-start']
  return ['left-start', 'right-start']
}

function choosePlacement(
  preferredPlacement: AnchoredPlacement,
  fallbackPlacements: readonly AnchoredPlacement[] | undefined,
  anchorRect: AnchoredRect,
  popoverHeight: number,
  viewportHeight: number,
  margin: number,
  offset: number,
) {
  const placements = fallbackPlacements && fallbackPlacements.length > 0
    ? [preferredPlacement, ...fallbackPlacements.filter((placement) => placement !== preferredPlacement)]
    : defaultFallbacks(preferredPlacement)

  const fitting = placements.find((placement) => verticalSpaceForPlacement(placement, anchorRect, viewportHeight, margin, offset) >= popoverHeight)
  if (fitting) return fitting

  return placements.reduce((best, placement) => {
    const bestSpace = verticalSpaceForPlacement(best, anchorRect, viewportHeight, margin, offset)
    const nextSpace = verticalSpaceForPlacement(placement, anchorRect, viewportHeight, margin, offset)
    return nextSpace > bestSpace ? placement : best
  }, placements[0] ?? preferredPlacement)
}

export function anchoredPopoverPosition({
  anchorRect,
  popoverWidth,
  popoverHeight,
  viewportWidth,
  viewportHeight,
  margin = 8,
  offset = 4,
  preferredPlacement = 'bottom-start',
  fallbackPlacements,
  minWidth = 'none',
  maxWidth = 'viewport',
}: AnchoredPopoverPositionInput): AnchoredPopoverPosition {
  const minWidthValue = resolveMinWidth(minWidth, anchorRect.width)
  const maxWidthValue = resolveMaxWidth(maxWidth, viewportWidth, margin, anchorRect.width)
  const constrainedWidth = Math.max(
    minWidthValue ?? 0,
    Math.min(popoverWidth, maxWidthValue ?? popoverWidth),
  )
  const placement = choosePlacement(
    preferredPlacement,
    fallbackPlacements,
    anchorRect,
    popoverHeight,
    viewportHeight,
    margin,
    offset,
  )
  const availableWidth = horizontalSpaceForPlacement(placement, anchorRect, viewportWidth, margin, offset)
  const availableHeight = verticalSpaceForPlacement(placement, anchorRect, viewportHeight, margin, offset)
  const constrainedHeight = Math.min(popoverHeight, availableHeight || Math.max(0, viewportHeight - margin * 2))
  const requestedLeft = xForPlacement(placement, anchorRect, constrainedWidth, offset)
  const requestedTop = yForPlacement(placement, anchorRect, constrainedHeight, offset)
  const left = clamp(requestedLeft, margin, viewportWidth - constrainedWidth - margin)
  const top = clamp(requestedTop, margin, viewportHeight - constrainedHeight - margin)

  return {
    left,
    top,
    placement,
    availableWidth,
    availableHeight,
    minWidth: minWidthValue,
    maxWidth: maxWidthValue,
    maxHeight: Math.max(0, availableHeight || viewportHeight - margin * 2),
  }
}

export function anchoredPointRect(left: number, top: number): AnchoredRect {
  return rectMetrics(left, top, 0, 0)
}
