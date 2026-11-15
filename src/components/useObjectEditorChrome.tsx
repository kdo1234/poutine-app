import type { DragEvent, MouseEvent, ReactNode } from 'react'
import { ObjectActionBar } from './ObjectDetailPanel'
import type { ObjectKind } from '../domain/types'
import type { ObjectReferenceLinkKind } from '../domain/objectReferenceLinks'
import type { WorkspaceOpenMode } from '../app/types'
import { closePanelActionOverflows } from '../app/panelActionOverflowEvents'
import type { ObjectHeaderActionsOptions } from './panelComposition'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import { type ObjectLinkSubject } from './useObjectLink'
import { ReferenceOpenButton } from './ReferenceOpenButton'

export interface UseObjectEditorChromeDeps {
  workspaceReady: boolean
  beginObjectReferenceDrag: (event: DragEvent<HTMLElement>, payload: { id: string; kind: ObjectReferenceLinkKind; title: string }) => void
  copyText: (text: string) => void | Promise<void>
  openObjectHistoryPanel: (kind: ObjectKind, id: string, title: string, filePath: string) => void | Promise<void>
  openObjectChatMenu: (event: MouseEvent<HTMLButtonElement>, kind: ObjectKind | 'chat' | 'day', id: string, title: string) => void | Promise<void>
  canUndoObjectFieldChange?: (objectKey: string) => boolean
  undoObjectFieldChange?: (objectKey: string) => void
  clearObjectDraft?: (objectKey: string) => void
  clearDirtyDraftBaseChanged?: (objectId: string) => void
  /**
   * Whether the object's file changed on disk under its draft (an incoming change, or a save
   * refused for a same-field conflict): its panel then offers Discard Changes / Save
   * Draft Over Latest Base (FR76). The panels' own editor states never carry this window fact.
   */
  dirtyDraftBaseChanged?: (objectId: string) => boolean
  /** "Save Draft Over Latest Base": let the next save resolve conflicts with the in-app values. */
  preferInAppVersionOnNextSave?: (kind: ObjectKind, objectId: string) => void
  /** "Discard Changes": re-read the file, adopt it as the save base and refresh open panels. */
  reloadObjectFromDisk?: (kind: ObjectKind, objectId: string) => Promise<unknown> | void
}

export function useObjectEditorChrome(deps: UseObjectEditorChromeDeps) {
  const {
    workspaceReady,
    beginObjectReferenceDrag,
    copyText,
    openObjectHistoryPanel,
    openObjectChatMenu,
    canUndoObjectFieldChange,
    undoObjectFieldChange,
    clearObjectDraft,
    clearDirtyDraftBaseChanged,
    dirtyDraftBaseChanged,
    preferInAppVersionOnNextSave,
    reloadObjectFromDisk,
  } = deps

  function renderObjectHeaderActions(options: ObjectHeaderActionsOptions) {
    const { kind, objectKey, saved, state, record, onDelete, onClone, onClose, onSnoozeTomorrow, showSnooze, pinned = false, onTogglePinned, archived = false, onToggleArchived, objectId, history, raw, onDiscardDraftAndReloadSavedObject, onSaveDraftOverLatestBase } = options
    const editObjectKey = objectKey ?? history?.id ?? objectId?.value ?? ''
    const stableObjectId = history?.id ?? objectId?.value ?? record?.id ?? objectKey ?? ''
    return (
      <ObjectActionBar
        kind={kind}
        workspaceReady={workspaceReady}
        saved={saved}
        record={record}
        state={state && stableObjectId && dirtyDraftBaseChanged?.(stableObjectId) ? { ...state, dirtyDraftBaseChanged: true } : state}
        onDelete={onDelete}
        onClone={onClone}
        onClose={onClose}
        onSnoozeTomorrow={onSnoozeTomorrow}
        showSnooze={showSnooze}
        pinned={pinned}
        onTogglePinned={onTogglePinned}
        archived={archived}
        onToggleArchived={onToggleArchived}
        objectId={objectId}
        history={history}
        raw={raw}
        extraActions={options.extraActions}
        commands={options.commands}
        editHistory={{
          canUndoField: Boolean(editObjectKey && canUndoObjectFieldChange?.(editObjectKey)),
          onUndoField: () => {
            if (!editObjectKey) return
            undoObjectFieldChange?.(editObjectKey)
            options.onFieldUndone?.()
          },
        }}
        onDiscardDraftAndReloadSavedObject={onDiscardDraftAndReloadSavedObject ?? (() => {
          // The file is read (and adopted as the save base) first, then the draft goes in one
          // step with the editors switching to the file: a discarded draft never shows the
          // stale record in between, which an editor holding its own text would re-emit.
          const reload = stableObjectId
            ? Promise.resolve(reloadObjectFromDisk?.(kind, stableObjectId))
            : Promise.resolve(null)
          void (async () => {
            try {
              const object = await reload
              options.draftReload?.beforeDiscard?.()
              if (editObjectKey) clearObjectDraft?.(editObjectKey)
              if (stableObjectId) clearDirtyDraftBaseChanged?.(stableObjectId)
              options.draftReload?.reloaded?.(object ?? null)
            } catch (error: unknown) {
              return reportUiPromiseFailure(error)
            }
          })()
        })}
        onSaveDraftOverLatestBase={onSaveDraftOverLatestBase ?? (() => {
          if (stableObjectId) preferInAppVersionOnNextSave?.(kind, stableObjectId)
          const result = options.save()
          void (async () => {
            try {
              await Promise.resolve(result)
              if (stableObjectId) clearDirtyDraftBaseChanged?.(stableObjectId)
            } catch (error: unknown) {
              return reportUiPromiseFailure(error)
            }
          })()
        })}
        onObjectIdDragStart={(event, nextObjectId) => beginObjectReferenceDrag(event, { id: nextObjectId.value, kind, title: nextObjectId.title })}
        onObjectIdClick={(event, nextObjectId) => {
          event.preventDefault()
          event.stopPropagation()
          closePanelActionOverflows()
          void copyText(nextObjectId.value)
        }}
        onHistory={(nextHistory) => void openObjectHistoryPanel(kind, nextHistory.id, nextHistory.title, nextHistory.filePath)}
        onChat={(event, nextHistory) => void openObjectChatMenu(event, kind, nextHistory?.id ?? '', nextHistory?.title ?? kind)}
      />
    )
  }

  function renderReferenceOpenButton(label: string, target: ObjectLinkSubject, onOpen: (mode: WorkspaceOpenMode) => void): ReactNode {
    return <ReferenceOpenButton label={label} target={target} onOpen={onOpen} />
  }

  return { renderObjectHeaderActions, renderReferenceOpenButton }
}
