import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { PaperRecord } from '../../domain/types'
import LinkedObjectWidget from './LinkedObjectWidget'

vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => null }))
vi.mock('../../app/paperPanelModel', () => ({ paperPanelReferenceModel: () => ({ linkedTaskTitle: 'Write report', linkedTaskExists: true }) }))
vi.mock('../ObjectPanelShared', () => ({
  LinkedObjectReferenceDisplay: ({ label, kind, id, title }: { label: string; kind: string; id?: string; title?: string }) => <div data-testid="linked">{label}|{kind}|{id}|{title}</div>,
}))

describe('LinkedObjectWidget', () => {
  it('shows the linked task under the label it is given', () => {
    render(<LinkedObjectWidget kind="paper" record={{ id: 'paper_1' } as PaperRecord} recordId="paper_1" errorKey="paper:paper_1"
      field={{ key: 'taskId', label: 'Linked task', references: 'task' } as ObjectFieldSchema} fields={['taskId']} value="task_9" error="" disabled={false} onChange={() => undefined} />)
    expect(screen.getByTestId('linked').textContent).toBe('Linked task|task|task_9|Write report')
  })
})
