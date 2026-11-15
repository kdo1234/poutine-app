import { CodeTextEditor, type CodeTextEditorProps } from '../../components/CodeTextEditor'
import { learnPythonCompletion } from './pythonCompletion'

const NOTEBOOK_EXTENSIONS = [learnPythonCompletion]

/**
 * The shared `CodeTextEditor` in Python mode with the notebook's autocomplete
 * (limited to the in-app PyTorch subset, PLAN §14.3 S7). Loaded lazily through
 * `lazyNotebookEditor.ts`, like `lazyEditors.tsx` does for the plain editor.
 */
export function NotebookCodeEditor(props: Omit<CodeTextEditorProps, 'language' | 'extensions'>) {
  return <CodeTextEditor {...props} language="python" extensions={NOTEBOOK_EXTENSIONS} />
}
