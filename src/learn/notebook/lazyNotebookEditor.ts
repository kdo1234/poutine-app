import type { CodeTextEditorProps } from '../../components/CodeTextEditor'
import { preloadableLazy } from '../../components/preloadableLazy'

/** CodeMirror + Python mode + autocomplete, kept out of eagerly loaded bundles (same rationale as `src/components/lazyEditors.tsx`). */
export const NotebookCodeEditor = preloadableLazy<Omit<CodeTextEditorProps, 'language' | 'extensions'>>(
  'NotebookCodeEditor',
  async () => (await import('./NotebookCodeEditor')).NotebookCodeEditor,
)
