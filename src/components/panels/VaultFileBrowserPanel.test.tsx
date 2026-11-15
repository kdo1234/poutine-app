import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { initPlatformApi } from '../../platform/platformApi'
import { testPlatformApi } from '../../test/testPlatformApi'
import { VaultFileBrowserPanel } from './VaultFileBrowserPanel'

describe('VaultFileBrowserPanel paging (PF15)', () => {
  afterEach(() => {
    initPlatformApi(null as never)
  })

  it('shows a directory 200 entries at a time, with Load more for the rest', async () => {
    const files = Array.from({ length: 250 }, (_, index) => ({ path: `/vault/note/n${String(index).padStart(3, '0')}.md`, updatedAt: '2026-05-31T10:00:00.000Z' }))
    initPlatformApi(testPlatformApi({ listFiles: vi.fn(async () => files) }))
    render(<VaultFileBrowserPanel vaultPath="/vault" onOpenFile={() => {}} />)
    expect(await screen.findByText('n000.md')).toBeTruthy()
    expect(screen.getAllByRole('treeitem')).toHaveLength(200)
    fireEvent.click(screen.getByRole('button', { name: /Load more/u }))
    expect(screen.getAllByRole('treeitem')).toHaveLength(250)
    expect(screen.queryByRole('button', { name: /Load more/u })).toBeNull()
  })
})
