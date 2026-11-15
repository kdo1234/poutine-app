import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Compartment, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { Decoration, type DecorationSet, EditorView, crosshairCursor, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { python } from '@codemirror/lang-python'
import { ChevronsDownUp, ChevronsUpDown, Copy } from 'lucide-react'
import { EditorTextBridge } from './TextareaInput'

export type CodeTextEditorLanguage = 'toml' | 'python'

export type CodeTextEditorProps = {
  ariaLabel: string
  className?: string
  value: string
  onChange?: (value: string) => void
  onFocus?: () => void
  readOnly?: boolean
  actions?: ReactNode
  /** Syntax highlighting language. Defaults to `'toml'` (this editor's original and still most common use). */
  language?: CodeTextEditorLanguage
  /** Called on Shift+Enter instead of inserting a newline (e.g. "run this cell"). */
  onRunShortcut?: () => void
  /**
   * Grow with content instead of clamping to 15 lines with an internal
   * scroller. Use inside panels that own their scrolling (e.g. Settings):
   * a nested scroll container there stacks a second scrollbar against the
   * panel's and captures wheel events. Hides the expand/collapse control.
   */
  autoGrow?: boolean
  /**
   * 1-based line to highlight (e.g. the line a step-through trace is on);
   * `null`/omitted for none. Can change freely without recreating the editor.
   */
  highlightLine?: number | null
  /**
   * Extra CodeMirror extensions (e.g. a completion source). Read once, when
   * the editor is created — pass a stable (module-level) value.
   */
  extensions?: Extension[]
  /** Wrap long lines (default). `false` keeps one visual line per code line and scrolls sideways. Can change freely. */
  lineWrapping?: boolean
}

const setHighlightLine = StateEffect.define<number | null>()
const highlightLineDecoration = Decoration.line({ class: 'cm-highlighted-line' })

function highlightDecorations(state: EditorState, line: number | null | undefined): DecorationSet {
  if (line == null || line < 1 || line > state.doc.lines) return Decoration.none
  return Decoration.set([highlightLineDecoration.range(state.doc.line(line).from)])
}

/** A line highlight driven from React (`highlightLine`), initialised from `initial` when the view is created. */
function highlightLineField(initial: number | null | undefined) {
  return StateField.define<DecorationSet>({
    create: (state) => highlightDecorations(state, initial),
    update(decorations, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setHighlightLine)) return highlightDecorations(transaction.state, effect.value)
      }
      return decorations.map(transaction.changes)
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}

function languageExtension(language: CodeTextEditorLanguage): Extension {
  return language === 'python' ? python() : StreamLanguage.define(toml)
}

const poutineHighlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.definitionKeyword], color: 'var(--syntax-keyword)' },
  { tag: [tags.atom, tags.bool], color: 'var(--syntax-atom)' },
  { tag: [tags.number, tags.integer, tags.float], color: 'var(--syntax-number)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--syntax-string)' },
  { tag: [tags.propertyName, tags.variableName], color: 'var(--syntax-property)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket], color: 'var(--syntax-punctuation)' },
])

const poutineEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--field-bg)',
    color: 'var(--text)',
    font: '12px/1.45 -apple-system, BlinkMacSystemFont, sans-serif',
  },
  '&.cm-focused': {
    outline: '2px solid var(--accent)',
    outlineOffset: '-1px',
  },
  '.cm-content': {
    caretColor: 'var(--text)',
    padding: 'var(--space-2-5) 0',
  },
  '.cm-line': {
    padding: '0 var(--space-3)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--field-bg)',
    borderInlineEnd: '1px solid var(--border-soft)',
    color: 'var(--muted-2)',
    flexShrink: 0,
  },
  '.cm-lineNumbers': {
    flex: '0 0 calc(3ch + 10px)',
    width: 'calc(3ch + 10px)',
    minWidth: 'calc(3ch + 10px)',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'flex-end',
    width: 'calc(3ch + 10px)',
    minWidth: 'calc(3ch + 10px)',
    maxWidth: 'calc(3ch + 10px)',
    padding: '0 var(--space-2-5) 0 0',
    textAlign: 'end',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--field-bg-focus)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--field-bg-focus)',
    color: 'var(--text)',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 24%, transparent)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 32%, transparent)',
    outline: '1px solid var(--accent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 44%, transparent)',
  },
  '.cm-highlighted-line': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent)',
    boxShadow: 'inset 3px 0 0 var(--accent)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--panel)',
    color: 'var(--text)',
    border: '1px solid var(--border-soft)',
    borderRadius: '6px',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 24%, transparent)',
    color: 'var(--text)',
  },
  '.cm-completionDetail': {
    color: 'var(--muted-2)',
    fontStyle: 'normal',
    marginInlineStart: '0.6em',
  },
})

export function CodeTextEditor({ ariaLabel, className, value, onChange, onFocus, readOnly = false, actions, language = 'toml', onRunShortcut, autoGrow = false, highlightLine = null, extensions, lineWrapping = true }: CodeTextEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onFocusRef = useRef(onFocus)
  const onRunShortcutRef = useRef(onRunShortcut)
  const valueRef = useRef(value)
  const highlightLineRef = useRef(highlightLine)
  const extensionsRef = useRef(extensions)
  const lineWrappingRef = useRef(lineWrapping)
  const wrapCompartmentRef = useRef(new Compartment())
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    onChangeRef.current = onChange
    onFocusRef.current = onFocus
    onRunShortcutRef.current = onRunShortcut
    valueRef.current = value
    highlightLineRef.current = highlightLine
  }, [onChange, onFocus, onRunShortcut, value, highlightLine])

  useEffect(() => {
    if (!hostRef.current) return undefined
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          dropCursor(),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          languageExtension(language),
          syntaxHighlighting(poutineHighlightStyle),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          wrapCompartmentRef.current.of(lineWrappingRef.current ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({
            'aria-label': `${ariaLabel} code editor`,
            spellcheck: 'false',
          }),
          EditorView.focusChangeEffect.of((_, focusing) => {
            if (focusing) onFocusRef.current?.()
            return null
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            onChangeRef.current?.(update.state.doc.toString())
          }),
          keymap.of([
            {
              key: 'Shift-Enter',
              run: () => {
                if (!onRunShortcutRef.current) return false
                onRunShortcutRef.current()
                return true
              },
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
          ]),
          poutineEditorTheme,
          highlightLineField(highlightLineRef.current),
          ...(extensionsRef.current ?? []),
        ],
      }),
    })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [ariaLabel, readOnly, language])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setHighlightLine.of(highlightLine) })
  }, [highlightLine])

  useEffect(() => {
    lineWrappingRef.current = lineWrapping
    viewRef.current?.dispatch({ effects: wrapCompartmentRef.current.reconfigure(lineWrapping ? EditorView.lineWrapping : []) })
  }, [lineWrapping])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    })
  }, [value])

  return (
    <div className={className}>
      <EditorTextBridge
        label={ariaLabel}
        className="code-text-editor-accessible-input"
        value={value}
        readOnly={readOnly}
        onChange={onChange}
        onFocus={onFocus}
      />
      <div className={[
        'code-text-editor',
        expanded && !autoGrow ? 'is-expanded' : '',
        autoGrow ? 'code-text-editor-autogrow' : '',
      ].filter(Boolean).join(' ')}>
        <div className="code-text-editor-actions">
          {actions}
          {!autoGrow && (
            <button
              type="button"
              className="button-base button-icon-inline"
              aria-label={expanded ? `Collapse ${ariaLabel}` : `Expand ${ariaLabel}`}
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
            </button>
          )}
          <button
            type="button"
            className="button-base button-icon-inline"
            aria-label={`Copy ${ariaLabel}`}
            onClick={() => void navigator.clipboard?.writeText(value)}
          >
            <Copy size={14} />
          </button>
        </div>
        <div ref={hostRef} />
      </div>
    </div>
  )
}
