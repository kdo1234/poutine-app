import type { ComponentProps } from 'react'
import { join } from 'node:path'
import { act, render, waitFor } from '@testing-library/react'
import { $getRoot, $getSelection, $isRangeSelection, $isTextNode, type LexicalEditor } from 'lexical'
import { vi } from 'vitest'
import { VaultSettingsInnerProvider } from '../app/contexts/VaultSettingsContextHooks'
import type { VaultSettingsApi } from '../app/contexts/VaultSettingsContextTypes'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import { MarkdownBodyEditor, type MarkdownBodyEditorCommands } from '../components/MarkdownBodyEditor'
import { defaultVaultSettings } from '../services/vaultSettings'
import { ReadModelTestProvider } from './readModelTestClient'

// The real MDXEditor/Lexical stack (no editor mocks), so the saved markdown is exactly what the
// app would write to the vault.

type LexicalRoot = HTMLElement & { __lexicalEditor?: LexicalEditor }

type EditorExtraProps = Partial<Pick<ComponentProps<typeof MarkdownBodyEditor>, 'onPromoteCheckbox' | 'onUndoPromotedTask' | 'onError' | 'searchObjectReferences' | 'linkedTaskLines' | 'onRenameLinkedTask' | 'onToggleLinkedTask' | 'missingTaskIds'>>

// A vault root under this repo, not a public temp directory.
const vaultPath = join(process.cwd(), 'src/test/fixtures/markdown-editor-vault')

// poutine-view blocks render a live query: they need the vault settings and a read model.
const vaultSettingsApi: VaultSettingsApi = {
  vaultPath,
  vaultSettings: defaultVaultSettings,
  setVaultSettings: () => undefined,
  workspaceReady: true,
  setWorkspaceReady: () => undefined,
  showAppError: () => undefined,
  resolveAppErrors: () => undefined,
  setVaultConfigFileErrors: () => undefined,
}

// The editor keeps a module-level draft cache keyed by note id; every render gets its own note.
let noteSequence = 0

type EditorValueProps = Partial<Pick<ComponentProps<typeof MarkdownBodyEditor>, 'valueRevision' | 'valueHash' | 'explicitReloadToken' | 'autoFocusOnMount'>>

export async function renderMarkdownEditor(value: string, options: { deviceClass?: DeviceClass; props?: EditorExtraProps; noteId?: string } = {}) {
  const onChange = vi.fn()
  const onError = vi.fn()
  const commandsRef: { current: MarkdownBodyEditorCommands | null } = { current: null }
  const noteId = options.noteId ?? `note_harness_${++noteSequence}`
  const tree = (nextValue: string, valueProps: EditorValueProps = {}) => (
    <ReadModelTestProvider index={null}>
      <VaultSettingsInnerProvider value={vaultSettingsApi}>
        <DeviceClassContext.Provider value={options.deviceClass ?? 'mac'}>
          <MarkdownBodyEditor value={nextValue} vaultPath={vaultPath} noteId={noteId} onChange={onChange} onError={onError} commandsRef={commandsRef} {...options.props} {...valueProps} />
        </DeviceClassContext.Provider>
      </VaultSettingsInnerProvider>
    </ReadModelTestProvider>
  )
  const view = render(tree(value))
  /** The parent hands the open editor a new value (a load, a sync or an outside change). */
  const setValue = async (nextValue: string, valueProps: EditorValueProps = {}) => {
    await act(async () => {
      view.rerender(tree(nextValue, valueProps))
    })
  }
  const root = await waitFor(() => {
    const element = view.container.querySelector<LexicalRoot>('[contenteditable="true"]')
    if (!element?.__lexicalEditor) throw new Error('editor not ready')
    return element
  })
  const editor = root.__lexicalEditor!
  /** The markdown the editor would save now (flushes pending typing, writes nothing). */
  const savedMarkdown = () => {
    let markdown: string | null = null
    commandsRef.current?.rewriteMarkdown((current) => {
      markdown = current
      return current
    })
    if (markdown === null) throw new Error('editor commands not ready')
    return markdown as string
  }
  return { ...view, onChange, onError, editor, root, savedMarkdown, setValue }
}

/** Lets the editor's deferred work run (microtasks, timers, the commit debounce is not reached). */
export async function settleEditor() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}

/** Types one character per discrete Lexical update, like keystrokes. */
export async function typeText(editor: LexicalEditor, text: string) {
  for (const character of text) {
    await act(async () => {
      editor.update(() => {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertText(character)
      }, { discrete: true })
    })
  }
}

export async function placeCaretAtEnd(editor: LexicalEditor) {
  await act(async () => {
    editor.update(() => {
      const texts = $getRoot().getAllTextNodes()
      const last = texts[texts.length - 1]
      if ($isTextNode(last)) last.select()
      else $getRoot().selectEnd()
    }, { discrete: true })
  })
}
