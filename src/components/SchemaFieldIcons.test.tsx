import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import { schemaFieldIcon } from './SchemaFieldIcons'

describe('schemaFieldIcon', () => {
  it('uses the project folder icon for project and parent project references', () => {
    const { container } = render(
      <>
        {schemaFieldIcon(projectField('projectId', 'Project'))}
        {schemaFieldIcon(projectField('parentProjectId', 'Parent project'))}
      </>,
    )

    expect(container.querySelectorAll('.lucide-folder')).toHaveLength(2)
    expect(container).not.toHaveTextContent('p')
  })

  it('shows a reference field with its kind icon, so a paper reference is not a note (#5)', () => {
    const icon = (references: 'paper' | 'note') => render(<>{schemaFieldIcon({ ...projectField('ref', 'Ref'), references, idPrefix: references })}</>).container.querySelector('svg')?.getAttribute('class')
    expect(icon('paper')).not.toBe(icon('note'))
  })
})

function projectField(key: string, label: string): ObjectFieldSchema {
  return {
    key,
    label,
    type: 'id',
    references: 'project',
    idPrefix: 'project',
    ui: { control: 'reference', order: 10 },
  }
}
