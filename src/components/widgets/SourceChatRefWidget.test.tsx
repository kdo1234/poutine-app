import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { TaskRecord } from '../../domain/types'
import SourceChatRefWidget from './SourceChatRefWidget'

vi.mock('../../app/contexts/PanelHelpersContextHooks', () => ({ usePanelKit: () => ({ objectReferenceLabel: (id: string) => `Chat ${id}` }) }))
vi.mock('../../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultPath: '/vault' }) }))
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({ navActions: {} }) }))
vi.mock('../ObjectReferenceFields', () => ({
  SourceChatReferenceDisplay: ({ chatId, title, vaultPath }: { chatId?: string; title: string; vaultPath: string }) => <div data-testid="chat">{chatId}|{title}|{vaultPath}</div>,
}))

describe('SourceChatRefWidget', () => {
  it('shows the chat the record came from', () => {
    render(<SourceChatRefWidget kind="task" record={{ id: 'task_1', sourceChatId: 'chat_1' } as TaskRecord} recordId="task_1" errorKey="task:task_1"
      field={{} as ObjectFieldSchema} fields={['sourceChatId']} value="chat_1" error="" disabled={false} onChange={() => undefined} />)
    expect(screen.getByTestId('chat').textContent).toBe('chat_1|Chat chat_1|/vault')
  })
})
