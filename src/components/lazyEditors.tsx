import type { CodeTextEditorProps } from './CodeTextEditor'
import type { MarkdownBodyEditorProps } from './MarkdownBodyEditor'
import type { ObjectHistoryPanelProps } from './ObjectHistoryPanel'
import { loadMarkdownBodyEditor } from './markdownBodyEditorLoader'
import { preloadableLazy } from './preloadableLazy'

export const CodeTextEditor = preloadableLazy<CodeTextEditorProps>('CodeTextEditor', async () => (await import('./CodeTextEditor')).CodeTextEditor)

export const MarkdownBodyEditor = preloadableLazy<MarkdownBodyEditorProps>('MarkdownBodyEditor', async () => (await loadMarkdownBodyEditor()).MarkdownBodyEditor)

export const ObjectHistoryPanel = preloadableLazy<ObjectHistoryPanelProps>('ObjectHistoryPanel', async () => (await import('./ObjectHistoryPanel')).ObjectHistoryPanel)
