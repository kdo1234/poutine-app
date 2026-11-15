import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SectionGroup, SectionStack } from './SectionStack'

describe('SectionStack (UI-6)', () => {
  it('makes each rendered child one group, and a group of several elements one child', () => {
    const { container } = render(
      <SectionStack className="object-form">
        <SectionGroup><span>Fields</span><small>Save error</small></SectionGroup>
        {null}
        <div className="related-list">Subtasks</div>
        {false}
        <div className="related-list">Notes</div>
      </SectionStack>,
    )
    const stack = container.firstElementChild as HTMLElement
    expect(stack).toHaveClass('section-stack', 'object-form')
    // A section that renders nothing is no group, so it leaves no line: three groups, two lines between them.
    expect([...stack.children].map((child) => child.textContent)).toEqual(['FieldsSave error', 'Subtasks', 'Notes'])
    expect(stack.firstElementChild).toHaveClass('section-group')
  })
})
