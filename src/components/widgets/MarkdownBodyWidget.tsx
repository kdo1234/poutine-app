import { useState, type ReactNode } from 'react'
import { useVaultDrafts } from '../../app/contexts/VaultDraftsContextHooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { unknownScalarText } from '../../domain/unknownText'
import { recordFieldValue } from '../../app/objectFormModel'
import { hasPendingLocalEdit, usePendingLocalEditTracking } from '../../app/pendingLocalEdits'
import { usePlatformUiPolicy } from '../../app/platformPolicy'
import { useNoteBodyEditorBinding } from '../../app/useNoteBodyEditorBinding'
import { MarkdownBodyField } from './MarkdownBodyField'
import type { WidgetProps } from './widgetTypes'

/**
 * A body editor for any kind that names it. A note's panel uses MarkdownBodyField directly, with its extras.
 * The editor's `panelId` scopes panel commands (Find): a kind with this widget passes its record id.
 */
export default function MarkdownBodyWidget({ kind, record, recordId, errorKey, field, disabled, onChange }: WidgetProps): ReactNode {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const { vaultPath } = useVaultSettings()
  const { draftField } = useVaultDrafts()
  const chrome = usePlatformUiPolicy().noteEditorChrome === 'notes' ? 'notes' : 'toolbar'
  usePendingLocalEditTracking(container, vaultPath, recordId)
  // The saved text is the record's, not the draft the form passes as `value`: the binding reads the draft itself.
  const binding = useNoteBodyEditorBinding({
    noteId: recordId,
    baseBody: unknownScalarText(recordFieldValue(record, field.key)),
    draftBody: draftField<string | undefined>(recordId, field.key, undefined),
    pendingLocalEdit: hasPendingLocalEdit(vaultPath, recordId),
  })
  return (
    <MarkdownBodyField
      panelId={recordId}
      recordId={recordId}
      errorKey={errorKey}
      kindLabel={kind}
      label={field.label}
      disabled={disabled}
      value={binding.value}
      binding={binding}
      chrome={chrome}
      containerRef={setContainer}
      onChange={(next) => onChange(field.key, next)}
    />
  )
}
