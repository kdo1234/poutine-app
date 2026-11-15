import { useCodeBlockEditorContext, type CodeBlockEditorProps } from '@mdxeditor/editor'
import { markdownTextLines } from '../domain/markdownLineEndings'
import { TextareaInput } from './TextareaInput'

export function PlainTextCodeBlockEditor({ code, language }: CodeBlockEditorProps) {
  const { setCode, parentEditor } = useCodeBlockEditorContext()
  const label = language || 'Plain text'
  return (
    <div className="markdown-code-block" data-language={language || undefined}>
      <span className="markdown-code-block-language">{label}</span>
      <TextareaInput
        label={`${label} code`}
        className="markdown-code-block-field"
        textareaClassName="textarea-control-input markdown-code-block-input"
        rows={Math.max(1, markdownTextLines(code).length)}
        spellCheck={false}
        readOnly={!parentEditor.isEditable()}
        value={code}
        onChange={setCode}
      />
    </div>
  )
}
