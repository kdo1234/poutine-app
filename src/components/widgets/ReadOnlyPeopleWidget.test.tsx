import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { PaperRecord } from '../../domain/types'
import ReadOnlyPeopleWidget from './ReadOnlyPeopleWidget'

vi.mock('../../app/contexts/ReferencesContextHooks', () => ({ useReferences: () => ({ personNamesForIds: (ids: string[]) => ids.map((id) => `Name ${id}`) }) }))

describe('ReadOnlyPeopleWidget', () => {
  it('shows the names of the people it is given', () => {
    render(<ReadOnlyPeopleWidget kind="paper" record={{ id: 'paper_1' } as PaperRecord} recordId="paper_1" errorKey="paper:paper_1"
      field={{} as ObjectFieldSchema} fields={['participants']} value={['person_a', 'person_b']} error="" disabled={false} onChange={() => undefined} />)
    expect(document.body.textContent).toBe('Name person_a, Name person_b')
  })
})
