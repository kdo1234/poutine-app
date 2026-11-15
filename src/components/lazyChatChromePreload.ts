import { preloadableLazy } from './preloadableLazy'

/** The lazy chat chrome chunks and their preload; lazyChatChrome.tsx renders them. */
export const TabTitle = preloadableLazy<{ chatId?: string }>('AssistantChatTabTitle', async () => (await import('./AssistantChatChrome')).AssistantChatTabTitle)
export const TabIcon = preloadableLazy<{ size?: number }>('AssistantChatTabIcon', async () => (await import('./AssistantChatChrome')).AssistantChatTabIcon)
export const NavTitle = preloadableLazy('PhoneChatNavTitle', async () => (await import('./AssistantChatChrome')).PhoneChatNavTitle)
export const ChatList = preloadableLazy('ChatListPanel', async () => (await import('./ChatListPanel')).ChatListPanel)

export function preloadChatChrome() {
  return Promise.all([TabTitle, TabIcon, NavTitle, ChatList].map((component) => component.preload()))
}
