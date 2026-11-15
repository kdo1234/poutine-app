import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { goldenRecord } from '../domain/golden/goldenSamples'
import { noteDraftTags } from '../domain/objectEditorState'
import { parseWorkspaceObjectForKind, serializeWorkspaceObjectForSave } from '../domain/objectYaml'
import type { NoteRecord, TaskRecord } from '../domain/types'
import { TagSetInput } from '../components/TagSetInput'
import { taskToEditorDraft } from './appHelpers'

// The walkthrough saw a chip "Tag undefined" on a task and a note whose files hold real tags. Each layer from the file to the chip:
describe('tags from the file to the chip (A3b: where does "Tag undefined" come from)', () => {
  it.each(['task', 'note'] as const)('a %s file with two tags reads, drafts and shows exactly those two', (kind) => {
    const text = serializeWorkspaceObjectForSave(kind, goldenRecord(kind, { tags: ['alpha', 'beta'] }), { preserveUnknownFrom: null }).text
    const read = parseWorkspaceObjectForKind(text, kind)
    const tags = kind === 'task' ? taskToEditorDraft(read as TaskRecord).tags : noteDraftTags(read as NoteRecord, (_id, _field, fallback) => fallback)
    expect(tags).toEqual(['alpha', 'beta'])
    render(<TagSetInput label="Tags" tags={tags ?? []} onChange={() => undefined} />)
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Tag alpha', 'Tag beta'])
  })

  it('a value that is not text never becomes a chip', () => {
    render(<TagSetInput label="Tags" tags={['alpha', undefined as unknown as string]} onChange={() => undefined} />)
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Tag alpha'])
  })
})
