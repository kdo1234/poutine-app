import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionMenu } from './ActionMenu'
import { MenuItem } from './FormAtoms'
import { TextButton } from './TextButton'
import type { CodingAgentId } from '../domain/codingAgentHarness'
import {
  codingAgentCatalog,
  codingAgentEffortLabel,
  codingAgentEffortsFor,
  codingAgentModelListFailure,
  codingAgentNoModelsNote,
  codingAgentRunChoiceLabel,
  codingAgentRunPickerLabel,
  effortAfterModelChange,
  type CodingAgentModelOption,
  type CodingAgentRunChoice,
} from '../domain/codingAgentModels'
import { listCodingAgentModels } from '../services/codingAgentModelList'

const menuStyle = { maxHeight: '24rem' } as const
const menuFallbackPlacements = ['bottom-start'] as const

type Listing = { models: readonly CodingAgentModelOption[] | null; error: string; loading: boolean }

export type CodingAgentRunPickerProps = {
  agent: CodingAgentId
  /** The chat this pill belongs to; the choice is that chat's own (its context's `agentRuns`). */
  chatId: string
  value: CodingAgentRunChoice
  onChange: (choice: CodingAgentRunChoice) => void
  disabled?: boolean
}

/**
 * The chat composer's second pill while the chat's model is a coding agent: the agent's model and
 * thinking level for this chat, sent with its runs (src/app/assistantChatAdapter.ts
 * `chatRequestOptions`). Opening the menu asks main for the agent's live model list.
 */
export function CodingAgentRunPicker({ agent, chatId, value: choice, onChange, disabled }: CodingAgentRunPickerProps) {
  const [open, setOpen] = useState(false)
  const [listing, setListing] = useState<Listing>({ models: null, error: '', loading: false })
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const label = codingAgentRunPickerLabel(agent)

  // One listing per agent while this pill is mounted; a result for an agent no longer shown is dropped.
  const listedFor = useRef<CodingAgentId | null>(null)
  const shownAgent = useRef(agent)
  useEffect(() => {
    shownAgent.current = agent
    listedFor.current = null
    setListing({ models: null, error: '', loading: false })
  }, [agent])
  useEffect(() => {
    if (!open || agent === 'claude-code' || listedFor.current === agent) return
    listedFor.current = agent
    setListing({ models: null, error: '', loading: true })
    const failed = { models: [], error: codingAgentModelListFailure(agent), loading: false }
    const load = async () => {
      try {
        const result = await listCodingAgentModels(agent)
        if (shownAgent.current !== agent) return
        setListing(result.ok ? { models: result.models, error: '', loading: false } : failed)
      } catch {
        // best-effort: a failed listing leaves the default model and says so on the pill's menu
        if (shownAgent.current === agent) setListing(failed)
      }
    }
    void load()
  }, [open, agent])

  const catalog = useMemo(() => {
    const base = codingAgentCatalog(agent, listing.models)
    // A saved model the listing does not show stays choosable, so the pill never shows one model and runs another.
    if (!choice.model || base.models.some((option) => option.id === choice.model)) return base
    return { ...base, models: [...base.models, { id: choice.model, label: choice.model, efforts: base.defaultModelEfforts }] }
  }, [agent, listing.models, choice.model])
  const efforts = codingAgentEffortsFor(catalog, choice.model)

  const save = onChange
  const chooseModel = (model: string) => save({ model, effort: effortAfterModelChange(catalog, model, choice.effort) })
  const chooseEffort = (effort: string) => save({ ...choice, effort })

  const row = (key: string, text: string, selected: boolean, onClick: () => void) => (
    <MenuItem key={key} bare role="menuitemradio" aria-checked={selected} onClick={onClick}>
      <span className="model-menu-line">
        <span className="model-menu-check" aria-hidden="true">{selected ? '✓' : ''}</span>
        <span className="model-menu-text">
          <span className="model-menu-name">{text}</span>
        </span>
      </span>
    </MenuItem>
  )

  return (
    <span ref={rootRef} className="model-pill coding-agent-run-pill" data-chat-id={chatId || undefined}>
      <TextButton className="model-pill-trigger" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {codingAgentRunChoiceLabel(catalog, choice)}
      </TextButton>
      {open ? (
        <ActionMenu className="model-picker-menu" style={menuStyle} data-chat-id={chatId} anchorRef={rootRef} placement="top-start" fallbackPlacements={menuFallbackPlacements} aria-label={label} onDismiss={() => setOpen(false)}>
          <div className="model-menu-group" role="presentation">
            <div className="model-menu-heading">Model</div>
            {row('model:', 'Default', choice.model === '', () => chooseModel(''))}
            {catalog.models.map((option) => row(`model:${option.id}`, option.label, choice.model === option.id, () => chooseModel(option.id)))}
            {listing.loading ? <div className="model-menu-heading" role="status">Listing models…</div> : null}
            {listing.error ? <div className="model-menu-heading model-menu-note" role="status">{listing.error}</div> : null}
            {!listing.error && !listing.loading && listing.models?.length === 0 ? <div className="model-menu-heading model-menu-note" role="status">{codingAgentNoModelsNote(agent)}</div> : null}
          </div>
          {efforts.length > 0 ? (
            <div className="model-menu-group" role="presentation">
              <div className="model-menu-heading">Thinking</div>
              {row('effort:', 'Default', choice.effort === '', () => chooseEffort(''))}
              {efforts.map((effort) => row(`effort:${effort}`, codingAgentEffortLabel(effort), choice.effort === effort, () => chooseEffort(effort)))}
            </div>
          ) : null}
        </ActionMenu>
      ) : null}
    </span>
  )
}
