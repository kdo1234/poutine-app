import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { setupAppTestLifecycle, renderBootedApp, appSettingsForTestVault, findLatestWorkspaceGroup, installMediaRecorder, installWorkspaceApi } from '../test/appTestUtils'
import { personFile, saveCurrentObject, seedVaultFiles } from './objectWorkflowTestHelpers'
import { runModel } from '../services/ai'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import { at } from '../test/at';
import { vaultTextWriteSpy } from '../test/vaultTextWrites'

function transcriptViewer() {
  const element = document.querySelector('.transcript-readable-text')
  expect(element).toBeTruthy()
  return element as HTMLElement
}
function expectTranscriptText(text: string) {
  expect(transcriptViewer().textContent).toBe(text || 'Transcript')
}
async function openNewTranscriptPanel(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
  await user.click(await screen.findByRole('button', { name: /new transcript/i }))
  return findLatestWorkspaceGroup()
}
async function startNewTranscriptRecording(user: ReturnType<typeof userEvent.setup>) {
  await openNewTranscriptPanel(user)
  await user.click(screen.getByRole('button', { name: /^start recording$/i }))
}
async function startNewTranscriptRecordingInRightGroup(user: ReturnType<typeof userEvent.setup>) {
  await openNewTranscriptPanel(user)
  const rightGroup = await screen.findByRole('region', { name: /right workspace tab group/i })
  await user.click(within(rightGroup).getByRole('button', { name: /^start recording$/i }))
  await waitFor(() => expect(within(rightGroup).getByRole('button', { name: /^stop recording$/i })).toBeEnabled())
  return rightGroup
}

describe('Poutine object workflows 4', () => {
  setupAppTestLifecycle()

  it('creates a live transcript, transcribes chunks, and asks local Qwen for task suggestions', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/person/person_riley.toml': personFile('person_riley', 'Riley'),
    })
    let chunkIndex = 0
    api.transcribeAudio.mockImplementation(async () => {
      chunkIndex += 1
      // Two chunks are the whole recording. The test's recorder rotates every few milliseconds: answering every later
      // chunk too kept the app re-rendering, and on a Windows computer the test took 40 s instead of 13.
      if (chunkIndex > 2) return new Promise<never>(() => undefined)
      return { text: chunkIndex === 1 ? 'first chunk' : 'first chunk second chunk', accepted: true }
    })
    installMediaRecorder()
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    await user.click(await screen.findByRole('button', { name: /new transcript/i }))
    const participantInput = await screen.findByLabelText(/^participants$/i, { selector: 'input' })
    await user.click(screen.getByRole('button', { name: /^add participants$/i }))
    await user.type(participantInput, 'Riley')
    await user.click(screen.getByRole('option', { name: 'Riley' }))
    const transcriptPanel = await findLatestWorkspaceGroup()
    await waitFor(() => expect(within(transcriptPanel).getByText('Riley')).toBeInTheDocument())
    const participantInputAfterAdd = within(transcriptPanel).getByLabelText(/^participants$/i, { selector: 'input' })
    expect(participantInputAfterAdd).toHaveValue('')
    expect(participantInputAfterAdd).toHaveAttribute('placeholder', '')
    expect(screen.getByRole('button', { name: /^add participants$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^start recording$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^expand transcript$/i })).toBeInTheDocument()
    expect(screen.queryByText('Ready to record')).not.toBeInTheDocument()
    expect(document.querySelector('.transcript-status-meter')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^start recording$/i }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringContaining('/vault/transcript/transcript_'),
      expect.stringContaining('format = "poutine.transcript.v1"'),
    ))
    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: /^stop recording$/i })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Recording/)
    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(transcriptViewer().textContent).toContain('first chunk second chunk'))
    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringContaining('/vault/transcript/transcript_'),
      expect.stringContaining('first chunk second chunk'),
    ))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const taskExtractionMessages = vi.mocked(runModel).mock.calls[0]?.[1] ?? []
    expect(taskExtractionMessages.every((message) => message.role !== 'system')).toBe(true)
    expect(taskExtractionMessages[0]?.content).toContain('As a project manager')
    expect(taskExtractionMessages[0]?.content).toContain('### Date Policy')
    expect(taskExtractionMessages[0]?.content).toContain('<current_date>')
    expect(taskExtractionMessages[0]?.content).toContain('<query_people>')
    expect(taskExtractionMessages[0]?.content).toContain('<discussion_input>')
    expect(taskExtractionMessages[0]?.content).toContain('first chunk')
    expect(screen.queryByLabelText(/^suggestion text$/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: /task suggestion 1 title/i })).not.toBeInTheDocument()

    await saveCurrentObject(user)

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringContaining('/vault/transcript/transcript_'),
      expect.stringContaining('format = "poutine.transcript.v1"'),
    ))
  })
  it('uses native Apple Speech for live transcripts when selected', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { transcriptBackend: 'apple-speech', transcriptOnDeviceOnly: true }))
    api.startAudioTranscriptionRecording = vi.fn(async () => ({ ok: true as const }))
    api.stopAudioTranscriptionRecording = vi.fn(async () => ({ text: 'native live transcript', accepted: true, confidence: 0.95 }))
    let speechResultCallback: ((data: { text: string; isFinal: boolean; confidence?: number }) => void) | null = null
    api.startSpeechRecognition = vi.fn(async () => ({ ok: true as const }))
    api.stopSpeechRecognition = vi.fn(async () => ({ ok: true as const }))
    api.onSpeechRecognitionResult = vi.fn((callback: (data: { text: string; isFinal: boolean; confidence?: number }) => void) => {
      speechResultCallback = callback
      return vi.fn()
    })
    api.onSpeechRecognitionError = vi.fn(() => vi.fn())
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    // E2 transcript journal: the live start carries the journal keys (recording id + owning transcript).
    await waitFor(() => expect(api.startSpeechRecognition).toHaveBeenCalledWith({
      language: 'en',
      requireOnDevice: true,
      recordingId: expect.stringMatching(/^rec_/),
      ownerId: expect.stringMatching(/^transcript_/),
      retryId: expect.stringMatching(/^rec_/),
      retryOwnerId: expect.stringMatching(/^transcript_/),
    }))
    // A failed recording's kept clip is keyed by this recording and owned by this transcript.
    const [liveStart] = vi.mocked(api.startSpeechRecognition).mock.calls[0] as [Record<string, string>]
    expect(liveStart.retryId).toBe(liveStart.recordingId)
    expect(liveStart.retryOwnerId).toBe(liveStart.ownerId)
    expect(api.startAudioTranscriptionRecording).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^stop recording$/i })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Recording/)

    expect(screen.queryByLabelText(/^transcript$/i, { selector: 'textarea' })).not.toBeInTheDocument()
    await act(async () => {
      speechResultCallback?.({ text: 'native live', isFinal: false, confidence: 0.4 })
      speechResultCallback?.({ text: 'native live transcript with many lines', isFinal: true, confidence: 0.95 })
    })
    await waitFor(() => expect(transcriptViewer().textContent).toContain('native live transcript with many lines'))
    await act(async () => {
      speechResultCallback?.({ text: 'trailing partial words', isFinal: false, confidence: 0.4 })
    })
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
    await waitFor(() => expect(api.stopSpeechRecognition).toHaveBeenCalled())
    await waitFor(() => expect(document.querySelector('.transcript-readable-shell')).toHaveClass('is-expanded'))
    expect(document.querySelector('.transcript-readable-text')).toHaveTextContent('native live transcript with many lines')
    expect(document.querySelector('.transcript-readable-text')).toHaveTextContent('trailing partial words')
    expect(api.stopAudioTranscriptionRecording).not.toHaveBeenCalled()
  })
  it('does not turn filler-only live transcript audio into task suggestions', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio
      .mockResolvedValueOnce({ text: 'Um yeah okay right, uh huh, thanks everyone.', accepted: true })
      .mockResolvedValue({ text: '', accepted: false, confidence: 0, reason: 'no-speech' })
    vi.mocked(runModel).mockResolvedValue({
      content: '[]',
      inputTokens: 12,
      outputTokens: 1,
      cachedTokens: 0,
      latencyMs: 25,
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(1))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    const taskExtractionMessages = vi.mocked(runModel).mock.calls.at(-1)?.[1] ?? []
    expect(taskExtractionMessages[0]?.content).toContain('<discussion_input>')
    expect(taskExtractionMessages[0]?.content).toContain('Um yeah okay')
    expect(screen.queryByLabelText(/^task suggestion 1$/i, { selector: 'textarea' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^create task$/i })).not.toBeInTheDocument()
    // The live region holds only the status text, not the Start/Stop control (V-L4).
    expect(screen.getByRole('button', { name: /^start recording$/i })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^$/)
    expect(screen.getByRole('status')).not.toHaveTextContent(/Completed extracting 0 task/i)
  })
  it('shows task extraction status without stale low-confidence audio detail', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let transcriptCall = 0
    api.transcribeAudio.mockImplementation(async () => {
      transcriptCall += 1
      if (transcriptCall === 1) {
        return {
          text: 'noise',
          accepted: false,
          confidence: 0.12,
          reason: 'low-confidence',
        }
      }
      return transcriptCall === 2 ? { text: 'Alex should follow up with the launch owner.', accepted: true } : { text: '', accepted: false, confidence: 0, reason: 'no-speech' }
    })
    let resolveExtraction: (value: Awaited<ReturnType<typeof runModel>>) => void = () => undefined
    vi.mocked(runModel).mockImplementationOnce(async () => new Promise((resolve) => {
      resolveExtraction = resolve
    }))
    const recorder = installMediaRecorder({ manualChunks: true })
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    // Chunks arrive when the test sends them, not on the recorder's 250 ms wall-clock interval.
    recorder.emitChunk()
    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(1))
    recorder.emitChunk()
    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Extracting task/i))
    expect(screen.getByRole('status')).not.toHaveTextContent(/low-confidence/i)
    // "Extracting tasks." shows before the extractor reaches runModel (it loads its module first);
    // resolving earlier would call the no-op placeholder and leave the real call pending forever.
    await waitFor(() => expect(runModel).toHaveBeenCalledTimes(1))

    // Not inside act: `await act(async)` keeps flushing while React work is queued. The recorder
    // is manual here, so no timer chunk can keep React busy while the extraction settles.
    resolveExtraction({
      content: '[]',
      inputTokens: 12,
      outputTokens: 1,
      cachedTokens: 0,
      latencyMs: 25,
    })
    await waitFor(() => expect(screen.getByRole('status')).not.toHaveTextContent(/Extracting task/i))
    expect(screen.getByRole('status')).not.toHaveTextContent(/Completed extracting 0 task/i)
    expect(screen.getByRole('status')).not.toHaveTextContent(/low-confidence/i)
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('shows automatic transcript task suggestion errors when the selected model fails', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio
      .mockResolvedValueOnce({ text: 'Alex should follow up with the launch owner.', accepted: true })
      .mockResolvedValue({ text: '', accepted: false, confidence: 0, reason: 'no-speech' })
    vi.mocked(runModel).mockRejectedValue(new Error('MLX generation failed.'))
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(1))
    await waitFor(() => expect(runModel).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Task extraction failed: MLX generation failed/i))
    expect(document.body).toHaveTextContent(/Task extraction failed: MLX generation failed/i)
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('extracts transcript tasks after stop when the final live chunk has no speech', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let chunkIndex = 0
    api.transcribeAudio.mockImplementation(async () => {
      chunkIndex += 1
      return chunkIndex === 1
        ? { text: 'Alex should follow up with the launch owner by tomorrow.', accepted: true }
        : { text: '', accepted: false, confidence: 0, reason: 'no-speech' }
    })
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        '- title: Follow up with the launch owner',
        '  assignees: [person_alex]',
        '  dueDateEvidence: tomorrow',
        '  urgent: false',
      ].join('\n'),
      inputTokens: 12,
      outputTokens: 12,
      cachedTokens: 0,
      latencyMs: 25,
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(transcriptViewer()).toHaveTextContent('Alex should follow up'))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    expect(await screen.findByRole('textbox', { name: 'Task suggestion 1 title' })).toHaveValue('Follow up with the launch owner')
  })
  it('normalizes relative due date evidence from transcript task suggestions like evals', async () => {
    const api = installWorkspaceApi()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-05-20T12:00:00.000Z'))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    api.transcribeAudio.mockResolvedValue({ text: 'Alex should prepare the launch notes by next Friday.', accepted: true })
    vi.mocked(runModel).mockResolvedValueOnce({
      content: [
        '- title: Prepare launch notes',
        '  assignees: [person_alex]',
        '  dueDateEvidence: by next Friday',
        '  urgent: false',
      ].join('\n'),
      inputTokens: 12,
      outputTokens: 10,
      cachedTokens: 0,
      latencyMs: 25,
    })
    installMediaRecorder()
    await renderBootedApp()

    await openNewTranscriptPanel(user)
    const dateField = await screen.findByLabelText(/^date$/i, { selector: 'input' })
    fireEvent.change(dateField, { target: { value: '2026-05-15' } })
    await user.click(screen.getByRole('button', { name: /^start recording$/i }))

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(1))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))

    await waitFor(() => expect(runModel).toHaveBeenCalled())
    expect(await screen.findByRole('textbox', { name: 'Task suggestion 1 title' })).toHaveValue('Prepare launch notes')
    expect(screen.getByLabelText('Task suggestion 1 due date')).toHaveValue('2026-05-22')
    expect(screen.getByRole('checkbox', { name: 'Task suggestion 1 urgent' })).not.toBeChecked()
  })
  it('keeps recording new live transcript chunks while previous chunks are transcribing', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    // Concurrent chunk transcription is the optional Whisper engines' path
    // (Apple Speech, the default since E2, streams instead).
    api.readAppSettings.mockResolvedValue(appSettingsForTestVault('/vault', { transcriptBackend: 'mlx-whisper' }))
    const pendingTranscripts: Array<() => void> = []
    api.transcribeAudio.mockImplementation(async () => new Promise((resolve) => {
      pendingTranscripts.push(() => resolve({ text: `chunk ${pendingTranscripts.length}`, accepted: true }))
    }))
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(screen.getByRole('button', { name: /^stop recording$/i })).toBeEnabled()
    pendingTranscripts.splice(0).forEach((resolve) => resolve())
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('rotates finalized live transcript segments instead of sending cumulative audio', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio.mockResolvedValue({ text: 'same transcript', accepted: true })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    const audioCalls = api.transcribeAudio.mock.calls as unknown as Array<[Uint8Array, string]>
    const firstBytes = at(audioCalls, 0)[0]
    const secondBytes = at(audioCalls, 1)[0]
    const decoder = new TextDecoder()
    expect(decoder.decode(firstBytes)).toContain('audio-1')
    expect(decoder.decode(secondBytes)).not.toContain('audio-1')
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('does not append rejected live transcript chunks', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio.mockResolvedValue({
      text: '실� 실� 실� 실� 실� 실�',
      accepted: false,
      reason: 'corrupted',
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/corrupted replacement characters/i))
    expectTranscriptText('')
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('keeps a repeated live chunk: chunks are disjoint audio, so the repeat is real speech', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    api.transcribeAudio
      .mockResolvedValueOnce({ text: 'Yes.', accepted: true })
      .mockResolvedValueOnce({ text: 'Yes.', accepted: true })
      .mockResolvedValue({ text: '', accepted: false, confidence: 0, reason: 'no-speech' })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expectTranscriptText('Yes. Yes.'))
    expect(screen.getByRole('status')).not.toHaveTextContent(/repeated transcript text/i)
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('appends each live chunk verbatim, never trimming it against the previous one', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let chunkIndex = 0
    api.transcribeAudio.mockImplementation(async () => {
      chunkIndex += 1
      return {
        text: chunkIndex === 1
          ? 'Alpha, beta gamma delta.'
          : chunkIndex === 2 ? 'gamma delta epsilon' : '',
        accepted: chunkIndex <= 2,
        ...(chunkIndex > 2 ? { reason: 'no-speech' } : {}),
      }
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expectTranscriptText('Alpha, beta gamma delta. gamma delta epsilon'))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('keeps repeated numeric boundary words and normalizes spoken numbers', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let chunkIndex = 0
    api.transcribeAudio.mockImplementation(async () => {
      chunkIndex += 1
      return {
        text: chunkIndex === 1
          ? 'I counted five'
          : chunkIndex === 2 ? '5 more and twenty one total' : '',
        accepted: chunkIndex <= 2,
        ...(chunkIndex > 2 ? { reason: 'no-speech' } : {}),
      }
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expectTranscriptText('I counted 5 5 more and 21 total'))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
  })
  it('starts a new transcript line after a long pause between accepted chunks', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    let chunkIndex = 0
    let nowMs = 1000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    api.transcribeAudio.mockImplementation(async () => {
      chunkIndex += 1
      nowMs = chunkIndex === 1 ? 1000 : 7001
      if (chunkIndex > 2) return { text: '', accepted: false, confidence: 0, reason: 'no-speech' }
      return { text: chunkIndex === 1 ? 'before pause' : 'after pause', accepted: true }
    })
    installMediaRecorder()
    await renderBootedApp()

    await startNewTranscriptRecording(user)

    await waitFor(() => expect(api.transcribeAudio.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expectTranscriptText('before pause\nafter pause'))
    await user.click(screen.getByRole('button', { name: /^stop recording$/i }))
    now.mockRestore()
  })
  it('stops live transcript recording when the transcript tab is closed', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    const stream = installMediaRecorder()
    await renderBootedApp()

    const rightGroup = await startNewTranscriptRecordingInRightGroup(user)

    await user.click(within(rightGroup).getAllByRole('button', { name: /close tab/i }).at(-1) as HTMLElement)

    await waitFor(() => expect(stream.getTracks).toHaveBeenCalled())
  })
  it('does not show save-and-close while recording a transcript', async () => {
    const user = userEvent.setup()
    installWorkspaceApi()
    const stream = installMediaRecorder()
    await renderBootedApp()

    const rightGroup = await startNewTranscriptRecordingInRightGroup(user)
    await user.type(within(rightGroup).getByLabelText(/^transcript name$/i, { selector: 'input' }), 'Live note')

    expect(within(rightGroup).queryByRole('button', { name: /^save and close transcript$/i })).not.toBeInTheDocument()
    await user.click(within(rightGroup).getByRole('button', { name: /^stop recording$/i }))
    await waitFor(() => expect(stream.getTracks).toHaveBeenCalled())
  })
  it('turns structured transcript task suggestions into editable create-task rows', async () => {
    const user = userEvent.setup()
    const api = installWorkspaceApi()
    await seedVaultFiles(api, {
      '/vault/transcript/transcript_260510_1300.toml': serializeWorkspaceObject('transcript', {
        id: 'transcript_260510_1300',
        name: 'Vendor call',
        date: '2026-05-10',
        participants: [],
        transcript: '',
        taskSuggestions: [{
          title: 'Follow up with vendor',
          assignees: ['person_riley'],
          dueDate: '2026-05-20',
          urgent: true,
        }],
        createdAt: '2026-05-10T13:00:00.000Z',
        updatedAt: '2026-05-10T13:00:00.000Z',
      }, { preserveUnknownFrom: null }),
    })
    await renderBootedApp()

    await waitFor(() => expect(screen.getByRole('button', { name: /^transcripts$/i })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: /^transcripts$/i }))
    await user.click(await screen.findByRole('button', { name: /Vendor call/i }))

    expect(screen.queryByRole('button', { name: /Follow up with vendor assignee/i })).not.toBeInTheDocument()
    const suggestionTitle = await screen.findByRole('textbox', { name: 'Task suggestion 1 title' })
    expect(suggestionTitle).toHaveValue('Follow up with vendor')
    expect(screen.getByLabelText('Task suggestion 1 due date')).toHaveValue('2026-05-20')
    expect(screen.getByRole('checkbox', { name: 'Task suggestion 1 urgent' })).toBeChecked()
    const suggestionDueDate = screen.getByLabelText('Task suggestion 1 due date')
    fireEvent.change(suggestionTitle, { target: { value: 'Edited vendor follow up' } })
    fireEvent.change(suggestionDueDate, { target: { value: '2026-05-21' } })
    await user.click(screen.getByRole('checkbox', { name: 'Task suggestion 1 urgent' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create task from suggestion 1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Create task from suggestion 1' }))

    await waitFor(() => expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('name = "Edited vendor follow up"'),
    ))
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('dueDate = 2026-05-21'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('assignees = ["person_riley"]'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('urgent = false'),
    )
    expect(vaultTextWriteSpy(api)).toHaveBeenCalledWith(
      expect.stringMatching(/^\/vault\/task\/task_[a-z0-9]{8}.toml$/),
      expect.stringContaining('transcriptId = "transcript_'),
    )
  })
})

