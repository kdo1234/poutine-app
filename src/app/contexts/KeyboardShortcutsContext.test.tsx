import { render } from '@testing-library/react'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { runPanelFindCommand } from '../panelFindCommands'
import { KeyboardShortcutsProvider } from './KeyboardShortcutsContext'

describe('KeyboardShortcutsProvider find', () => {
  it('opens find on the browser panel a forwarded key came from, not the focused panel, and finds in that panel\'s page', () => {
    const setFocused = vi.fn()
    const setFind = vi.fn()
    const runPageFind = vi.fn()
    render(
      <KeyboardShortcutsProvider
        runAppCommand={vi.fn()}
        runPageFind={runPageFind}
        focusedWorkspacePanelId="note:1"
        activeRightWorkspaceTabIds={[]}
        activeWorkspaceTabId="note:1"
        visibleWorkspacePanelIds={new Set(['note:1', 'browser:1'])}
        panelFindState={{ 'browser:1': { open: true, query: 'cat' }, 'note:1': { open: true, query: 'dog' } }}
        setPanelFindState={setFind}
        setFocusedWorkspacePanelId={setFocused}
        panelFindInputRefs={createRef() as never}
      >
        <div />
      </KeyboardShortcutsProvider>,
    )
    expect(runPanelFindCommand('find.open', 'browser:1')).toBe(true)
    expect(setFocused).toHaveBeenCalledWith('browser:1')
    expect(runPanelFindCommand('find.next', 'browser:1')).toBe(true)
    expect(runPageFind).toHaveBeenCalledWith('cat', false, 'browser:1')
    expect(runPanelFindCommand('find.previous')).toBe(true)
    expect(runPageFind).toHaveBeenLastCalledWith('dog', true, 'note:1')
  })
})
