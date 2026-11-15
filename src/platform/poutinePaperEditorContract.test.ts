import { recordWithDefaults } from '../domain/newRecord'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import contract from '../../shared/contracts/paper-editor/contract.json' with { type: 'json' }
import openFixture from '../../shared/contracts/paper-editor/request.open.json' with { type: 'json' }
import markRowCreatedFixture from '../../shared/contracts/paper-editor/request.markRowCreated.json' with { type: 'json' }
import markRowCreateFailedFixture from '../../shared/contracts/paper-editor/request.markRowCreateFailed.json' with { type: 'json' }
import markPersonCreatedFixture from '../../shared/contracts/paper-editor/request.markPersonCreated.json' with { type: 'json' }
import markPersonCreateFailedFixture from '../../shared/contracts/paper-editor/request.markPersonCreateFailed.json' with { type: 'json' }
import paperSavedFixture from '../../shared/contracts/paper-editor/event.paperSaved.json' with { type: 'json' }
import recognitionUpdatedFixture from '../../shared/contracts/paper-editor/event.recognitionUpdated.json' with { type: 'json' }
import rowCreateRequestedFixture from '../../shared/contracts/paper-editor/event.paperRowCreateRequested.json' with { type: 'json' }
import personCreatedFixture from '../../shared/contracts/paper-editor/event.paperPersonCreated.json' with { type: 'json' }
import paperClosedFixture from '../../shared/contracts/paper-editor/event.paperClosed.json' with { type: 'json' }
import gridSidecarFixture from '../../shared/contracts/paper-editor/sidecar.grid-v1.json' with { type: 'json' }
import freeformSidecarFixture from '../../shared/contracts/paper-editor/sidecar.freeform-v2.json' with { type: 'json' }
import { paperRecordAfterNativeSave, paperRecordWithInkDocument } from '../domain/paperInk'
import type { PaperRecord } from '../domain/types'
import type {
  NativePaperClosedEvent,
  NativePaperPersonCreatedEvent,
  NativePaperRecognitionEvent,
  NativePaperRowCreateEvent,
  NativePaperSavedEvent,
} from './poutinePaperEditor'

const mocks = vi.hoisted(() => ({
  plugin: {
    openPaper: vi.fn(),
    markRowCreated: vi.fn(),
    markRowCreateFailed: vi.fn(),
    addListener: vi.fn(),
  },
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn(() => true) },
  registerPlugin: vi.fn(() => mocks.plugin),
}))

import {
  markNativePaperPersonCreated,
  markNativePaperPersonCreateFailed,
  markNativePaperRowCreated,
  markNativePaperRowCreateFailed,
  nativePaperEditorEventNames,
  onNativePaperClosed,
  onNativePaperPersonCreated,
  onNativePaperRecognitionUpdated,
  onNativePaperRowCreateRequested,
  onNativePaperSaved,
  openNativePaperEditor,
} from './poutinePaperEditor'

// Compile-time half of the contract: every fixture payload must satisfy the
// TS event type the app consumes (tsc checks these assignments).
const typedEvents: {
  paperSaved: NativePaperSavedEvent
  recognitionUpdated: NativePaperRecognitionEvent
  paperRowCreateRequested: NativePaperRowCreateEvent
  paperPersonCreated: NativePaperPersonCreatedEvent
  paperClosed: NativePaperClosedEvent
} = {
  paperSaved: paperSavedFixture.payload,
  recognitionUpdated: { ...recognitionUpdatedFixture.payload, phase: 'htr' },
  paperRowCreateRequested: { ...rowCreateRequestedFixture.payload, rowType: 'task' },
  paperPersonCreated: personCreatedFixture.payload,
  paperClosed: paperClosedFixture.payload,
}

function paper(id: string, layout?: PaperRecord['layout']): PaperRecord {
  return recordWithDefaults('paper', {
    id,
    date: '2026-01-01',
    name: 'Contract',
    participants: [],
    ...(layout ? { layout } : {}),
    rows: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2025-12-31T00:00:00Z',
  })
}

describe('paper editor JS <-> native contract (shared/contracts/paper-editor)', () => {
  const posted: unknown[] = []

  beforeEach(() => {
    posted.length = 0
    vi.stubGlobal('webkit', { messageHandlers: { [contract.webKitHandler]: { postMessage: (message: unknown) => posted.push(message) } } })
    mocks.plugin.addListener.mockResolvedValue({ remove: vi.fn() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names the paper id with the single contract key', () => {
    expect(contract.idKey).toBe('paperId')
    for (const payload of [openFixture.payload, markRowCreatedFixture.payload, markRowCreateFailedFixture.payload, ...Object.values(typedEvents)]) {
      expect(payload).toHaveProperty(contract.idKey)
      expect(payload).not.toHaveProperty('pageId')
    }
  })

  it('posts the contract open payload over the WebKit handler', async () => {
    const { vaultId, paperId, mode, title, currentUserId, layout, modelId } = openFixture.payload
    await expect(openNativePaperEditor({ vaultId, paperId, mode: mode as 'edit', title, currentUserId, layout: layout as 'grid', modelId }))
      .resolves.toEqual(openFixture.result)
    expect(posted).toEqual([openFixture.payload])
  })

  it('posts the contract row acknowledgements over the WebKit handler', async () => {
    await markNativePaperRowCreated(markRowCreatedFixture.payload)
    await markNativePaperRowCreateFailed(markRowCreateFailedFixture.payload)
    expect(posted).toEqual([
      { action: markRowCreatedFixture.webKitAction, ...markRowCreatedFixture.payload },
      { action: markRowCreateFailedFixture.webKitAction, ...markRowCreateFailedFixture.payload },
    ])
  })

  it('posts the contract person acknowledgements over the WebKit handler (the row holds the id only once saved)', async () => {
    await markNativePaperPersonCreated(markPersonCreatedFixture.payload)
    await markNativePaperPersonCreateFailed(markPersonCreateFailedFixture.payload)
    expect(posted).toEqual([
      { action: markPersonCreatedFixture.webKitAction, ...markPersonCreatedFixture.payload },
      { action: markPersonCreateFailedFixture.webKitAction, ...markPersonCreateFailedFixture.payload },
    ])
    const actions = [markRowCreatedFixture, markRowCreateFailedFixture, markPersonCreatedFixture, markPersonCreateFailedFixture].map((fixture) => fixture.webKitAction)
    expect(actions).toEqual(contract.webKitActions)
  })

  it('only calls plugin methods that native registers', async () => {
    vi.unstubAllGlobals()
    mocks.plugin.openPaper.mockResolvedValue(openFixture.result)
    await openNativePaperEditor({ paperId: openFixture.payload.paperId })
    expect(contract.methods).toContain('openPaper')
    expect(openFixture.methods).toContain('openPaper')
  })

  it('subscribes to exactly the contract events', () => {
    expect([...nativePaperEditorEventNames].sort()).toEqual([...contract.events].sort())
  })

  it('delivers every contract event payload to its listener', async () => {
    const received: Record<string, unknown> = {}
    const unsubscribers = [
      onNativePaperSaved((event) => { received.paperSaved = event }),
      onNativePaperRecognitionUpdated((event) => { received.recognitionUpdated = event }),
      onNativePaperRowCreateRequested((event) => { received.paperRowCreateRequested = event }),
      onNativePaperPersonCreated((event) => { received.paperPersonCreated = event }),
      onNativePaperClosed((event) => { received.paperClosed = event }),
    ]
    for (const [name, payload] of Object.entries(typedEvents)) {
      globalThis.dispatchEvent(new CustomEvent(`${contract.windowEventPrefix}${name}`, { detail: payload }))
    }
    unsubscribers.forEach((unsubscribe) => unsubscribe())
    expect(received).toEqual(typedEvents)
  })

  it('does not map an old pageId event onto paperId (PROD-2: no shim)', () => {
    expect(contract).not.toHaveProperty('legacyIdKey')
    const received = vi.fn()
    const unsubscribe = onNativePaperSaved(received)
    const { paperId, ...rest } = paperSavedFixture.payload
    globalThis.dispatchEvent(new CustomEvent(`${contract.windowEventPrefix}paperSaved`, { detail: { ...rest, pageId: paperId } }))
    unsubscribe()
    expect(received.mock.calls.every(([event]) => !(event as { paperId?: string }).paperId)).toBe(true)
  })

  it('reads the Swift-encoded grid sidecar (pageId + row id keys)', () => {
    const page = paperRecordWithInkDocument(paper(gridSidecarFixture.pageId), gridSidecarFixture)
    expect(page.rows).toEqual([expect.objectContaining({ rowId: 'row_contract_1', type: 'task', objectId: 'task_contract_1', title: 'Ship it' })])
    expect(page.updatedAt).toBe(gridSidecarFixture.updatedAt)
  })

  it('reads the Swift-encoded freeform sidecar (pageId + row id keys)', () => {
    const page = paperRecordWithInkDocument(paper(freeformSidecarFixture.pageId, 'freeform'), freeformSidecarFixture)
    expect(page.rows).toEqual([expect.objectContaining({ rowId: 'rgroup_contract_1', type: 'task', title: 'Ship it' })])
  })

  it('applies a paperSaved event carrying a Swift sidecar and never throws on an unreadable one', () => {
    const page = paper(freeformSidecarFixture.pageId, 'freeform')
    const saved = paperRecordAfterNativeSave(page, { ...paperSavedFixture.payload, inkDocument: freeformSidecarFixture })
    expect(saved.rows.map((row) => row.rowId)).toEqual(['rgroup_contract_1'])

    const future = paperRecordAfterNativeSave(page, { ...paperSavedFixture.payload, inkDocument: { ...freeformSidecarFixture, format: 'poutine.paperInk.v9' } })
    expect(future).toEqual({ ...page, updatedAt: paperSavedFixture.payload.updatedAt })
  })
})
