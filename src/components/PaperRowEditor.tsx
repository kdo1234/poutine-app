import { cx } from '../app/uiText'
import { CheckboxInput, DateInput, SelectInput } from './FormAtoms'
import { TextInput } from './TextInput'
import { TextareaInput } from './TextareaInput'

/**
 * The editor of one paper (page) row: a task or a note line drawn on the page. Paper-owned
 * (KIND-2: declared under the paper descriptor's `[handWritten] modules`); a task row also edits
 * its urgency and due date.
 */
type PaperRowEditorKind = 'task' | 'note'

export type PaperRowEditorValue = {
  kind: PaperRowEditorKind
  title: string
  body?: string
  urgent?: boolean
  dueDate?: string
}

export type PaperRowEditorProps = {
  value: PaperRowEditorValue
  label?: string
  disabled?: boolean
  className?: string
  onChange: (value: PaperRowEditorValue) => void
}

export function PaperRowEditor({
  value,
  label = 'Page row',
  disabled = false,
  className,
  onChange,
}: PaperRowEditorProps) {
  function patch(nextValue: Partial<PaperRowEditorValue>) {
    onChange({ ...value, ...nextValue })
  }

  function updateKind(kind: string) {
    patch({ kind: kind as PaperRowEditorKind })
  }

  return (
    <fieldset className={cx('page-row-editor', className)} disabled={disabled} aria-label={label}>
      <label className="page-row-editor-kind">
        <span>Row type</span>
        <SelectInput label="Row type" controlClassName="field-control text-input-control" value={value.kind} onChange={updateKind}>
          <option value="task">Task</option>
          <option value="note">Note</option>
        </SelectInput>
      </label>
      <label className="page-row-editor-title">
        <span>Title</span>
        <TextInput label="Title" controlClassName="field-control text-input-control" value={value.title} onChange={(title) => patch({ title })} />
      </label>
      <label className="page-row-editor-body">
        <span>Body</span>
        <TextareaInput label="Body" value={value.body ?? ''} onChange={(body) => patch({ body })} />
      </label>
      {value.kind === 'task' ? (
        <div className="page-row-editor-task-fields">
          <CheckboxInput controlClassName="page-row-editor-urgent" label="Urgent" checked={Boolean(value.urgent)} onChange={(urgent) => patch({ urgent })}>
            Urgent
          </CheckboxInput>
          <label className="page-row-editor-due-date">
            <span>Due date</span>
            <DateInput label="Due date" controlClassName="field-control text-input-control date-picker-control" value={value.dueDate ?? ''} onChange={(dueDate) => patch({ dueDate })} />
          </label>
        </div>
      ) : null}
    </fieldset>
  )
}
