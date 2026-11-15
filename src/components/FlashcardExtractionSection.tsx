import { useState, type ReactNode } from 'react'
import { Sparkles } from 'lucide-react'
import { CheckboxInput } from './FormAtoms'
import { TextButton } from './TextButton'
import { PanelSection } from './ObjectPanelShared'
import { flashcardExtractionPrompt, parseFlashcardSuggestions, type FlashcardSuggestion } from '../domain/flashcardExtraction'
import { chatMessage } from '../domain/chatMessages'
import { createShortId } from '../domain/ids'
import { ollamaOptionPresets, runModel } from '../services/ai'
import { modelFromResolve } from '../services/resolveModel'
import { useModelConfig } from '../app/contexts/ModelConfigContextHooks'
import { useVaultSettings } from '../app/contexts/VaultSettingsContextHooks'
import { useRecordActions } from '../app/contexts/RecordActionsContextHooks'
import { errorMessageOr } from '../domain/errors.ts'

type SuggestionRow = FlashcardSuggestion & { checked: boolean }

type ExtractionStatus =
  | { phase: 'idle' }
  | { phase: 'running' }
  | { phase: 'review' }
  | { phase: 'created'; count: number }
  | { phase: 'error'; message: string }

/**
 * "Extract flashcards" panel section shared by note/source/transcript
 * panels. Prompt + YAML parsing live in src/domain/flashcardExtraction.ts;
 * selected suggestions become card objects via
 * RecordActions.cardCreateFromCapture with sourceId set to the owning
 * object.
 */
export function FlashcardExtractionSection({ sourceId, sourceText, disabled = false }: {
  sourceId: string
  sourceText: () => string
  disabled?: boolean
}): ReactNode {
  const { selectedModel, ollamaBaseUrl } = useModelConfig()
  const { workspaceReady } = useVaultSettings()
  const { cardCreateFromCapture } = useRecordActions()
  const [status, setStatus] = useState<ExtractionStatus>({ phase: 'idle' })
  const [suggestions, setSuggestions] = useState<SuggestionRow[]>([])
  const [creating, setCreating] = useState(false)

  const running = status.phase === 'running'
  const text = () => sourceText().trim()

  async function extract() {
    if (!workspaceReady || running) return
    const body = text()
    if (!body) {
      setStatus({ phase: 'error', message: 'Nothing to extract from yet.' })
      return
    }
    setStatus({ phase: 'running' })
    try {
      const model = modelFromResolve({ kind: 'background', selected: selectedModel, ollamaBaseUrl })
      const response = await runModel(
        model,
        [chatMessage(createShortId('chat'), 'user', flashcardExtractionPrompt(body))],
        // Keyed providers get their key in the Electron main process.
        undefined,
        undefined,
        { ollamaOptions: ollamaOptionPresets.deterministic, ollamaThink: false },
      )
      const parsed = parseFlashcardSuggestions(response.content)
      if (parsed.length === 0) {
        setStatus({ phase: 'error', message: 'The model found no flashcard-worthy pairs.' })
        return
      }
      setSuggestions(parsed.map((item) => ({ ...item, checked: true })))
      setStatus({ phase: 'review' })
    } catch (error) {
      setStatus({ phase: 'error', message: errorMessageOr(error, 'Flashcard extraction failed.') })
    }
  }

  async function createSelected() {
    // F3: the button stays enabled while cards save one at a time — without
    // this guard, a fast double-click (or double-tap) re-enters the loop and
    // creates every selected card twice.
    if (creating) return
    const selected = suggestions.filter((item) => item.checked)
    if (selected.length === 0) return
    setCreating(true)
    try {
      let created = 0
      for (const item of selected) {
        const card = await cardCreateFromCapture({ front: item.front, back: item.back, sourceId })
        if (card) created += 1
      }
      setSuggestions([])
      setStatus({ phase: 'created', count: created })
    } finally {
      setCreating(false)
    }
  }

  return (
    <PanelSection className="object-suggestion-section flashcard-extraction-section" title="Flashcards">
      {status.phase === 'review' && suggestions.length > 0 ? (
        <div className="object-suggestion-list" aria-label="Flashcard suggestions">
          {suggestions.map((item, index) => (
            <div className="object-suggestion-row flashcard-suggestion-row" key={index}>
              <CheckboxInput
                label={`Include "${item.front}"`}
                checked={item.checked}
                onChange={() => setSuggestions((current) => current.map((row, rowIndex) => (
                  rowIndex === index ? { ...row, checked: !row.checked } : row
                )))}
              />
              <div className="flashcard-suggestion-text">
                <span className="flashcard-suggestion-front">{item.front}</span>
                <span className="flashcard-suggestion-back">{item.back || '—'}</span>
              </div>
            </div>
          ))}
          <div className="flashcard-suggestion-actions">
            <TextButton disabled={!workspaceReady || creating || suggestions.every((item) => !item.checked)} onClick={() => void createSelected()}>
              {creating ? 'Creating…' : `Create ${suggestions.filter((item) => item.checked).length} card${suggestions.filter((item) => item.checked).length === 1 ? '' : 's'}`}
            </TextButton>
            <TextButton variant="subtle" disabled={creating} onClick={() => { setSuggestions([]); setStatus({ phase: 'idle' }) }}>
              Discard
            </TextButton>
          </div>
        </div>
      ) : (
        <div className="flashcard-extraction-controls">
          <TextButton
            icon={<Sparkles size={14} />}
            disabled={disabled || !workspaceReady || running}
            onClick={() => void extract()}
          >
            {running ? 'Extracting…' : 'Extract flashcards'}
          </TextButton>
          {status.phase === 'error' ? <span className="flashcard-extraction-note" role="alert">{status.message}</span> : null}
          {status.phase === 'created' ? (
            <span className="flashcard-extraction-note">{`Created ${status.count} card${status.count === 1 ? '' : 's'}.`}</span>
          ) : null}
        </div>
      )}
    </PanelSection>
  )
}
