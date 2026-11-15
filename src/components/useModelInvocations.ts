import { useRef, useState } from 'react'
import { updateAppSettingsEntries } from '../services/appSettingsPatch'
import { addUsageRecordToTotals, emptyUsageTotals, usageRecordTotalsDelta } from '../app/appState'
import { noVaultSelectedLabel } from '../domain/vaultSelection'
import type { ChatMessage, ModelConfig, UsageRecord, UsageTotals } from '../domain/types'
import type { AiRequestOptions, AiResponse } from '../services/ai'
import { ModelInvocationTracker, usageRecordLogEntry, type ActiveModelInvocation, type ModelInvocationSource } from '../services/modelInvocationTracking'
import { deviceIndexTransport } from '../services/deviceIndexService'
import { recordRuntimeBreadcrumb } from '../services/runtimeDiagnostics'
import { poutineRuntimeLogger } from '../services/logger'
import { errorMessage } from '../domain/errors.ts'

export interface UseModelInvocationsDeps {
  vaultPath: string
  /** The vault the usage is recorded under in the device index owner's usage store. */
  vaultId?: string
  sessionId: string
}

export function useModelInvocations({ vaultPath, vaultId = '', sessionId }: UseModelInvocationsDeps) {
  const [usageTotals, setUsageTotals] = useState<UsageTotals>(emptyUsageTotals)
  const modelInvocationTrackerRef = useRef(new ModelInvocationTracker())

  function persistUsageRecord(record: UsageRecord) {
    // The device index owner keeps usage in its app-local usage store (STORE-1 exemption).
    const service = vaultId ? deviceIndexTransport() : null
    if (service) {
      void service.store({ kind: 'log-usage', vaultId, record: record as unknown as Record<string, unknown> }).catch((error: unknown) => {
        poutineRuntimeLogger.exception('model_invocation.usage_log_failed', error, { recordId: record.id })
      })
    }
    if (vaultPath !== noVaultSelectedLabel) {
      const appendLogPromise = window.poutine?.appendVaultLog?.(vaultPath, [usageRecordLogEntry(record)])
      void appendLogPromise?.catch((error) => {
        poutineRuntimeLogger.exception('model_invocation.vault_log_failed', error, { recordId: record.id })
      })
    }
    // The stored totals grow by this record's amounts inside main's settings queue (ST1): a total
    // computed from this window's copy would drop another window's increment from the same instant.
    // Every window then hears the stored totals through the settings broadcast.
    setUsageTotals((current) => addUsageRecordToTotals(current, record))
    void updateAppSettingsEntries('usageTotals', { add: { ...usageRecordTotalsDelta(record) } }, window.poutine)
      .catch((error: unknown) => poutineRuntimeLogger.exception('model_invocation.usage_totals_write_failed', error, { recordId: record.id }))
  }

  function beginModelInvocation(
    source: ModelInvocationSource,
    config: ModelConfig,
    messages: ChatMessage[],
    requestOptions?: AiRequestOptions,
    relatedTaskId?: string,
  ) {
    const promptCharacters = messages.reduce((sum, message) => sum + message.content.length, 0)
    recordRuntimeBreadcrumb({
      category: 'model',
      event: 'invocation_start',
      details: {
        sourceKind: source,
        provider: config.provider,
        model: config.model,
        ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
        messageCount: messages.length,
        promptCharacters,
        openParallelRequests: modelInvocationTrackerRef.current.openParallelRequests,
        ...(requestOptions ? { requestOptions } : {}),
        ...(relatedTaskId ? { relatedTaskId } : {}),
      },
    })
    return modelInvocationTrackerRef.current.begin({
      source,
      config,
      messages,
      requestOptions,
      sessionId,
      taskId: relatedTaskId,
    })
  }

  function finishModelInvocation(invocation: ActiveModelInvocation, aiResponse: AiResponse) {
    const record = invocation.finish(aiResponse)
    recordRuntimeBreadcrumb({
      category: 'model',
      event: 'invocation_done',
      details: {
        id: record.id,
        sourceKind: record.source,
        provider: record.provider,
        model: record.model,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        promptCharacters: record.promptCharacters,
        responseCharacters: record.responseCharacters,
        durationMs: record.durationMs,
        latencyMs: record.latencyMs,
        openParallelRequestsAtEnd: record.openParallelRequestsAtEnd,
        status: record.status,
      },
    })
    persistUsageRecord(record)
    return record
  }

  function failModelInvocation(invocation: ActiveModelInvocation, error: unknown) {
    const record = invocation.fail(error)
    recordRuntimeBreadcrumb({
      category: 'model',
      event: 'invocation_error',
      details: {
        id: record.id,
        sourceKind: record.source,
        provider: record.provider,
        model: record.model,
        promptCharacters: record.promptCharacters,
        durationMs: record.durationMs,
        openParallelRequestsAtEnd: record.openParallelRequestsAtEnd,
        error: errorMessage(error),
      },
    })
    persistUsageRecord(record)
    return record
  }

  return {
    usageTotals,
    setUsageTotals,
    modelInvocationTrackerRef,
    beginModelInvocation,
    finishModelInvocation,
    failModelInvocation,
  }
}
