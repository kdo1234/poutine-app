import type { WorkspacePanel } from './types'
import { nextChatId } from '../services/chatVault'

export const liveTranscriptSliceMs = import.meta.env.MODE === 'test' ? 25 : 250
export const liveTranscriptSilenceThreshold = 0.035
export const liveTranscriptChunkSilenceMs = 1000
export const liveTranscriptMaxChunkMs = 6000
export const liveTranscriptAudioUnavailableMaxChunkMs = import.meta.env.MODE === 'test' ? 0 : liveTranscriptMaxChunkMs
/** How long a stop before a quit or vault switch waits for the last live chunks to be transcribed and saved. */
export const liveTranscriptStopDrainMs = import.meta.env.MODE === 'test' ? 200 : 20000
export const liveSuggestionDelayMs = import.meta.env.MODE === 'test' ? 10 : 800
const initialChatId = nextChatId()
export const initialWorkspacePanels: WorkspacePanel[] = import.meta.env.MODE === 'test' ? [{ id: `chat:${initialChatId}`, vaultId: '', type: 'chat', chatId: initialChatId }] : []
export const initialActiveWorkspaceTabId = import.meta.env.MODE === 'test' ? `chat:${initialChatId}` : ''
