import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeRenderPanelShell, type RenderPanelShell } from './renderPanelShell'
import type { WorkspacePanel } from './types'

function makeShell() {
  const setFocusedWorkspacePanelId = vi.fn()
  const renderPanelShell: RenderPanelShell = makeRenderPanelShell({
    renderPanelFindBar: (panelId) => <span>find-{panelId}</span>,
    renderPanelExpandAction: (panel) => <span>expand-{panel.id}</span>,
    setFocusedWorkspacePanelId,
  })
  return { renderPanelShell, setFocusedWorkspacePanelId }
}

describe('RenderPanelShell, the one shell type every panel receives', () => {
  it.each([
    ['raw', { id: 'raw-1', type: 'raw' }],
    ['browser', { id: 'browser-1', type: 'browser' }],
  ] as const)('draws the %s panel title, body, find bar and expand action, and reports focus', (_type, panelFields) => {
    const { renderPanelShell, setFocusedWorkspacePanelId } = makeShell()
    const panel = panelFields as unknown as WorkspacePanel
    render(<>{renderPanelShell(panel, 'My title', null, <p>body text</p>)}</>)

    expect(screen.getByLabelText('My title').tagName).toBe('SECTION')
    expect(screen.getByText('body text').textContent).toBe('body text')
    expect(screen.getByText(`find-${panel.id}`).textContent).toBe(`find-${panel.id}`)
    expect(screen.getByText(`expand-${panel.id}`).textContent).toBe(`expand-${panel.id}`)

    fireEvent.focus(screen.getByText('body text'))
    expect(setFocusedWorkspacePanelId).toHaveBeenCalledWith(panel.id)
  })

  it('leaves the expand action out when showExpandAction is false', () => {
    const { renderPanelShell } = makeShell()
    render(<>{renderPanelShell({ id: 'p1', type: 'raw' } as unknown as WorkspacePanel, 'T', null, <p>x</p>, undefined, undefined, undefined, undefined, false)}</>)

    expect(screen.queryAllByText('expand-p1').length).toBe(0)
    expect(screen.getByText('find-p1').textContent).toBe('find-p1')
  })
})
