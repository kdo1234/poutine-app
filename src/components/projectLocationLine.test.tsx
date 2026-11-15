import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./ProjectBreadcrumbField', () => ({ ProjectBreadcrumbField: (props: { label?: string }) => <span data-testid="breadcrumb">{props.label}</span> }))

const { renderProjectLocationLine } = await import('./projectLocationLine')

describe('renderProjectLocationLine', () => {
  it('renders the breadcrumb field with the props it is given', () => {
    const { getByTestId } = render(<>{renderProjectLocationLine({ label: 'Project' } as Parameters<typeof renderProjectLocationLine>[0])}</>)
    expect(getByTestId('breadcrumb').textContent).toBe('Project')
  })
})
