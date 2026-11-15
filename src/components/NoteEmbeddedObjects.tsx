import type { ReactNode } from 'react'
import type { NoteEmbeddedObjectsModel } from '../app/noteEmbeddedObjects'
import type { ObjectReferenceKind } from '../domain/objectReferences'
import { AlignedLinkedObjectsRail, LinkedObjectsSummary, LinkedObjectsToggle } from './LinkedObjects'

type NoteEmbeddedObjectsOpenHandler = (reference: { kind: ObjectReferenceKind; id: string }) => void

export function NoteEmbeddedObjectsToggle({
  count,
  pressed,
  disabled = false,
  onToggle,
}: {
  count: number
  pressed: boolean
  disabled?: boolean
  onToggle: () => void
}): ReactNode {
  return (
    <LinkedObjectsToggle
      count={count}
      pressed={pressed}
      disabled={disabled}
      showLabel="Show embedded links"
      hideLabel="Hide embedded links"
      onToggle={onToggle}
    />
  )
}

export function NoteEmbeddedObjectsRail({
  model,
  onOpenObject,
}: {
  model: NoteEmbeddedObjectsModel
  onOpenObject: NoteEmbeddedObjectsOpenHandler
}): ReactNode {
  const groups = Object.entries(model.byBlockKey)
    .map(([key, items], index) => ({ key, label: `Markdown block ${index + 1}`, items }))
  return (
    <div className="markdown-linked-rail" aria-label="Embedded note links">
      <LinkedObjectsSummary items={model.metadataItems} ariaLabel="Note metadata links" onOpenObject={onOpenObject} />
      <AlignedLinkedObjectsRail groups={groups} ariaLabel="Embedded links by markdown block" mode="markdown-block" onOpenObject={onOpenObject} />
    </div>
  )
}
