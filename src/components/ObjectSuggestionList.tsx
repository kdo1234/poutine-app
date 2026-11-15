import { useState, type MouseEvent } from 'react'
import { missingObjectLabel } from '../domain/liveObjectLabel'
import { dump } from 'js-yaml'
import { Flag, Info, Plus, X } from 'lucide-react'
import type { TranscriptTaskSuggestion } from '../domain/types'
import { AnchoredPopover } from './AnchoredPopover'
import { anchoredPointRect } from './anchoredPopoverPosition'
import { CheckboxInput, DateInput, EmptyState } from './FormAtoms'
import { blurInputOnEnter } from './inputKeyHandlers'
import { MultiObjectReferenceInput } from './ObjectReferenceControls'
import { resolvedObjectReference, type ResolvedObjectReference } from '../domain/objectReferences'
import type { ObjectReferenceSearch } from '../app/objectLinkSearch'
import { TextInput } from './TextInput'

type ObjectSuggestionListProps = {
  suggestions: TranscriptTaskSuggestion[]
  disabled?: boolean
  /** The read-model person search the assignee pickers offer (READ-1); a pick adds the person's id (KIND-3). */
  assigneeSearch?: ObjectReferenceSearch
  /** The current label of an assignee id (display only). */
  assigneeLabel?: (id: string) => string
  onOpenAssignee?: (id: string) => void
  onChange: (index: number, suggestion: TranscriptTaskSuggestion) => void
  onCreate: (index: number, suggestion: TranscriptTaskSuggestion) => void
  onRemove: (index: number) => void
}

function defaultAssigneeLabel(id: string) {
  return id
}

function suggestionYaml(suggestion: TranscriptTaskSuggestion) {
  return dump([{
    title: suggestion.title,
    assignees: suggestion.assignees,
    ...(suggestion.dueDateEvidence ? { dueDateEvidence: suggestion.dueDateEvidence } : {}),
    ...(suggestion.dueDate ? { dueDate: suggestion.dueDate } : {}),
    urgent: suggestion.urgent,
  }], { lineWidth: -1 }).trim()
}

export function ObjectSuggestionList({
  suggestions,
  disabled = false,
  assigneeSearch,
  assigneeLabel = defaultAssigneeLabel,
  onOpenAssignee,
  onChange,
  onCreate,
  onRemove,
}: ObjectSuggestionListProps) {
  const [assigneeInputs, setAssigneeInputs] = useState<Record<number, string>>({})
  const [openYamlPopover, setOpenYamlPopover] = useState<{ index: number; x: number; y: number } | null>(null)

  // Assignees are person ids (KIND-3): a pick adds the picked person's id, never a name.
  function addAssignee(index: number, suggestion: TranscriptTaskSuggestion, id: string) {
    if (!id || suggestion.assignees.includes(id)) return
    onChange(index, { ...suggestion, assignees: [...suggestion.assignees, id] })
    setAssigneeInputs((current) => ({ ...current, [index]: '' }))
  }

  function removeAssignee(index: number, suggestion: TranscriptTaskSuggestion, id: string) {
    onChange(index, { ...suggestion, assignees: suggestion.assignees.filter((assignee) => assignee !== id) })
  }

  function toggleYamlPopover(event: MouseEvent<HTMLButtonElement>, index: number) {
    const rect = event.currentTarget.getBoundingClientRect()
    setOpenYamlPopover((current) => current?.index === index
      ? null
      : { index, x: rect.left, y: rect.bottom + 6 })
  }

  return (
    <div className="object-suggestion-list" aria-label="Task Suggestions">
      {suggestions.length === 0 ? <EmptyState>No suggestions</EmptyState> : null}
      {suggestions.map((suggestion, index) => {
        const titleLabel = `Task suggestion ${index + 1} title`
        const assigneesLabel = `Task suggestion ${index + 1} assignees`
        const dueDateLabel = `Task suggestion ${index + 1} due date`
        const urgentLabel = `Task suggestion ${index + 1} urgent`
        const yamlLabel = `Suggestion ${index + 1} (raw)`
        const title = suggestion.title
        const assigneeInput = assigneeInputs[index] ?? ''
        const selectedAssignees: ResolvedObjectReference[] = suggestion.assignees.map((id) => {
          const label = assigneeLabel(id)
          return resolvedObjectReference('person', id, label || id, Boolean(label) && label !== id && label !== missingObjectLabel)
        })
        return (
          <div className="object-suggestion-row" key={index}>
            <div className="object-suggestion-title-field">
              <span className="sr-only">{titleLabel}</span>
              <TextInput
                controlClassName="field-bare"
                label={titleLabel}
                disabled={disabled}
                placeholder="Task title"
                value={title}
                onChange={(nextTitle) => onChange(index, { ...suggestion, title: nextTitle })}
              />
            </div>
            <div className="object-suggestion-controls">
              <MultiObjectReferenceInput
                label={assigneesLabel}
                kind="person"
                selectedReferences={selectedAssignees}
                search={assigneeSearch}
                query={assigneeInput}
                emptyLabel="Assignees"
                disabled={disabled}
                placeholder=""
                onQueryChange={(value) => setAssigneeInputs((current) => ({ ...current, [index]: value }))}
                onAdd={(reference) => addAssignee(index, suggestion, reference.id)}
                onRemove={(reference) => removeAssignee(index, suggestion, reference.id)}
                onOpen={onOpenAssignee ? (reference) => onOpenAssignee(reference.id) : undefined}
              />
              <div className="schema-field icon-checkbox-field object-suggestion-urgent-field">
                <CheckboxInput
                  label={urgentLabel}
                  disabled={disabled}
                  checked={suggestion.urgent === true}
                  icon={<span className="icon-checkbox-icon"><Flag className="schema-flag-icon" size={15} fill="currentColor" aria-hidden="true" /></span>}
                  onChange={(checked) => onChange(index, { ...suggestion, urgent: checked })}
                />
              </div>
              <div className="object-suggestion-date-field">
                <span className="sr-only">{dueDateLabel}</span>
                <DateInput
                  label={dueDateLabel}
                  controlClassName="field-bare"
                  disabled={disabled}
                  value={suggestion.dueDate ?? ''}
                  onKeyDown={blurInputOnEnter}
                  onChange={(dueDate) => {
                    onChange(index, {
                      ...suggestion,
                      ...(dueDate ? { dueDate } : { dueDate: undefined }),
                    })
                  }}
                />
              </div>
              <div className="object-suggestion-command-group">
                <div className="object-suggestion-yaml">
                  <button
                    type="button"
                    className="button-base button-icon-inline button-x"
                    aria-label={`Show ${yamlLabel}`}
                    aria-expanded={openYamlPopover?.index === index}
                    onClick={(event) => toggleYamlPopover(event, index)}
                  >
                    <Info size={14} />
                  </button>
                  {openYamlPopover?.index === index ? (
                    <AnchoredPopover
                      className="object-suggestion-yaml-popover"
                      role="dialog"
                      aria-label={yamlLabel}
                      anchorRect={anchoredPointRect(openYamlPopover.x, openYamlPopover.y)}
                      placement="bottom-start"
                      offset={0}
                      maxWidth={420}
                    >
                      <pre>{suggestionYaml(suggestion)}</pre>
                    </AnchoredPopover>
                  ) : null}
                </div>
                <div className="object-suggestion-row-actions">
                  <button
                    type="button"
                    className="button-base button-icon-inline button-x"
                    aria-label={`Create task from suggestion ${index + 1}`}
                    disabled={disabled || !title.trim()}
                    onClick={() => onCreate(index, suggestion)}
                  >
                    <Plus size={14} />
                  </button>
                  <button
                    type="button"
                    className="button-base button-icon-inline button-x"
                    aria-label={`Remove task suggestion ${index + 1}`}
                    disabled={disabled}
                    onClick={() => onRemove(index)}
                  >
                    <X />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
