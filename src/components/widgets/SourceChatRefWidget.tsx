import type { ReactNode } from 'react'
import { useNavigation } from '../../app/contexts/NavigationContextHooks'
import { usePanelKit } from '../../app/contexts/PanelHelpersContextHooks'
import { useVaultSettings } from '../../app/contexts/VaultSettingsContextHooks'
import { openChatAction, openChatAtMessageAction } from '../../app/actions/chatActions'
import { SourceChatReferenceDisplay } from '../ObjectReferenceFields'
import type { WidgetProps } from './widgetTypes'

export default function SourceChatRefWidget({ record }: WidgetProps<'task' | 'note'>): ReactNode {
  const { objectReferenceLabel } = usePanelKit()
  const { vaultPath } = useVaultSettings()
  const { navActions } = useNavigation()
  return (
    <SourceChatReferenceDisplay
      chatId={record.sourceChatId}
      messageId={record.sourceChatMessageId}
      title={record.sourceChatId ? objectReferenceLabel(record.sourceChatId) : ''}
      vaultPath={vaultPath}
      onOpenChat={(chatId) => openChatAction(navActions, chatId)}
      onOpenChatMessage={(chatId, messageId) => openChatAtMessageAction(navActions, chatId, messageId)}
    />
  )
}
