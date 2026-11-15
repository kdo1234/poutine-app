import { type CodeBlockEditorDescriptor } from '@mdxeditor/editor'
import { POUTINE_VIEW_BLOCK_LANGUAGE } from '../domain/poutineViewBlock'
import { PoutineViewCodeBlockEditor } from './PoutineViewBlock'

/**
 * MDXEditor code-block descriptor: renders `poutine-view` fenced blocks as
 * live views inside MarkdownBodyEditor. Other languages keep their behavior.
 */
export const poutineViewCodeBlockDescriptor: CodeBlockEditorDescriptor = {
  priority: 10,
  match: (language) => language === POUTINE_VIEW_BLOCK_LANGUAGE,
  Editor: PoutineViewCodeBlockEditor,
}
