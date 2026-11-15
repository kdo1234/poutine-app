import type { PlatformApi } from '../platform/platformApiTypes'
import { recordWithDefaults } from '../domain/newRecord'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, findChatComposer, findLatestWorkspaceGroup, installMediaRecorder, installWorkspaceApi } from '../test/appTestUtils'
import { saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import App from '../App'
import { openNewTaskPanel } from './object-workflows-4Shared'
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

async function startTaskNameFieldDictation(
  user: ReturnType<typeof userEvent.setup>,
  api: ReturnType<typeof installWorkspaceApi>,
  options: { transcript?: string; value?: string; cursor?: number } = {},
) {
  api.transcribeAudio.mockResolvedValue({ text: options.transcript ?? 'middle ' })
  installMediaRecorder()
  render(<App />)

  await openNewTaskPanel(user)
  const titleInput = await screen.findByLabelText(/^name$/i, { selector: 'input' }) as HTMLInputElement
  await user.type(titleInput, options.value ?? 'start end')
  titleInput.setSelectionRange(options.cursor ?? 6, options.cursor ?? 6)
  await user.click(screen.getByRole('button', { name: /transcribe task name/i }))
  return titleInput
}

describe('Poutine object workflows 4', () => {
  setupAppTestLifecycle()

  it('transcribes into task fields directly', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    installMediaRecorder()
    await renderBootedApp()

    await openNewTaskPanel(user)
    const titleInput = await screen.findByLabelText(/^name$/i, { selector: 'input' })
    expect(titleInput).toHaveValue('')

    const titleDictationButton = screen.getByRole('button', { name: /transcribe task name/i })
    fireEvent.pointerDown(titleDictationButton)
    // Empty Name is autofocused. The mic's pointerdown calls preventDefault so it must not steal that focus.
    expect(titleInput).toHaveFocus()
    fireEvent.click(titleDictationButton)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Recording'))
    expect(document.querySelector('.field-dictation-meter')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    expect(api.transcribeAudio).toHaveBeenCalledWith(expect.any(Uint8Array), expect.any(String), expect.objectContaining({ language: 'en' }))
    await waitFor(() => expect(screen.getByDisplayValue('transcribed audio')).toBeInTheDocument())
    expect(vaultTextWriteSpy(api)).not.toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('transcribed audio'),
    )
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('transcribed audio'),
    ))
    const taskGroup = await findLatestWorkspaceGroup()
    const projectInput = within(taskGroup).getByLabelText(/^project$/i, { selector: 'input' })
    await user.click(projectInput)
    await user.click(screen.getByRole('button', { name: /transcribe task project/i }))
    expect(screen.getByRole('button', { name: /stop recording task project/i })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: /stop recording task project/i }))
    await waitFor(() => expect(projectInput).toHaveValue('transcribed audio'))
  })
  it('uses Apple Speech for Mac field dictation when selected', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { transcriptBackend: 'apple-speech', transcriptOnDeviceOnly: true }))
    api.transcribeAudio.mockResolvedValue({ text: 'apple speech task', accepted: true, confidence: 0.95 })
    installMediaRecorder()
    await renderBootedApp()

    await openNewTaskPanel(user)

    await user.click(screen.getByRole('button', { name: /transcribe task name/i }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Recording'))
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.any(String),
      expect.objectContaining({ backend: 'apple-speech', language: 'en', requireOnDevice: true }),
    ))
    await waitFor(() => expect(screen.getByDisplayValue('apple speech task')).toBeInTheDocument())
  })
  it('animates field dictation meters from native mobile audio level events', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let audioLevelListener: ((data: { level: number; averagePower?: number; peakPower?: number }) => void) | undefined
    const cleanupAudioLevel = vi.fn()
    delete (api as Partial<PlatformApi>).transcribeAudio
    api.startAudioTranscriptionRecording = vi.fn(async () => ({ ok: true as const }))
    api.stopAudioTranscriptionRecording = vi.fn(async () => ({ text: 'native audio', accepted: true, confidence: 0.95 }))
    api.onSpeechAudioLevel = vi.fn((callback) => {
      audioLevelListener = callback
      return cleanupAudioLevel
    })
    await renderBootedApp()

    await openNewTaskPanel(user)

    await user.click(screen.getByRole('button', { name: /transcribe task name/i }))
    await waitFor(() => expect(api.startAudioTranscriptionRecording).toHaveBeenCalled())
    expect(api.onSpeechAudioLevel).toHaveBeenCalledOnce()

    await act(async () => {
      audioLevelListener?.({ level: 0.82, averagePower: -12, peakPower: -6 })
    })

    const meterBars = [...document.querySelectorAll<HTMLElement>('.field-dictation-meter i')]
    expect(meterBars.length).toBeGreaterThan(0)
    expect(meterBars.some((bar) => Number.parseInt(bar.style.getPropertyValue('--meter-height'), 10) > 5)).toBe(true)

    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))
    await waitFor(() => expect(screen.getByDisplayValue('native audio')).toBeInTheDocument())
    expect(cleanupAudioLevel).toHaveBeenCalled()
  })
  it('stops field dictation when the owning tab is closed', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    const stream = installMediaRecorder()
    await renderBootedApp()

    await openNewTaskPanel(user)
    await user.click(screen.getByRole('button', { name: /transcribe task name/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /stop recording task name/i })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: /close tab new task/i }))

    await waitFor(() => expect(stream.getTracks).toHaveBeenCalled())
  })
  it('inserts field transcript at the text cursor', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const titleInput = await startTaskNameFieldDictation(user, api)
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    await waitFor(() => expect(titleInput).toHaveValue('start middle end'))
  })
  it('uses the saved field cursor if the input loses focus before transcript processing finishes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const titleInput = await startTaskNameFieldDictation(user, api)
    titleInput.blur()
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    await waitFor(() => expect(titleInput).toHaveValue('start middle end'))
  })
  it('inserts field transcript into the current field value when transcript processing finishes', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    const titleInput = await startTaskNameFieldDictation(user, api, { transcript: 'current ', value: 'old value', cursor: 4 })
    fireEvent.change(titleInput, { target: { value: 'new value' } })
    titleInput.setSelectionRange(4, 4)
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    await waitFor(() => expect(titleInput).toHaveValue('new current value'))
  })
  it('does not insert low-confidence field transcript', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio.mockResolvedValue({
      text: 'made up garbage',
      accepted: false,
      confidence: 0.18,
      reason: 'likely-silence',
    })
    installMediaRecorder()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': serializeWorkspaceObject('person', recordWithDefaults('person', {
        id: 'person_riley',
        firstName: 'Riley',
        lastName: '',
        createdAt: '2026-05-10T12:00:00.000Z',
        updatedAt: '2026-05-10T12:00:00.000Z',
      }), { preserveUnknownFrom: null }),
    })
    await renderBootedApp()

    await openNewTaskPanel(user)
    const titleInput = await screen.findByLabelText(/^name$/i, { selector: 'input' })
    await user.type(titleInput, 'existing title')

    await user.click(screen.getByRole('button', { name: /transcribe task name/i }))
    await user.click(screen.getByRole('button', { name: /stop recording task name/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    expect(titleInput).toHaveValue('existing title')
    expect(await screen.findByRole('alert')).toHaveTextContent(/low-confidence transcript/i)
  })
  it('fuzzy matches dictated assignee names against existing people', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio.mockResolvedValue({ text: 'Kathrin Jonson' })
    installMediaRecorder()
    await renderBootedApp()

    const input = await findChatComposer(user)
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/person firstName:Kathryn lastName:Johnson')
    await user.click(screen.getByRole('button', { name: /send/i }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /Kathryn Johnson/i })).toBeInTheDocument())
    // Only a saved person can be referenced (a typed name never becomes an id).
    await saveCurrentObject(user)
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(expect.stringMatching(/^\/vault\/person\//), expect.stringContaining('firstName = "Kathryn"')))

    await openNewTaskPanel(user)
    await user.click(screen.getByRole('button', { name: /transcribe task assignee/i }))
    await user.click(screen.getByRole('button', { name: /stop recording task assignee/i }))

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    // The dictated name is a choosing moment (KIND-3): the person it names is added by id, as a chip.
    expect(await screen.findByRole('button', { name: /^open person Kathryn Johnson$/i })).toBeInTheDocument()
  })
})

