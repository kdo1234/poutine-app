/**
 * Kernel protocol (renderer <-> Pyodide worker), design doc §4. This file is
 * the message-shape contract shared by `kernelClient.ts` (renderer side) and
 * `kernel.worker.ts` (worker side) — keep both in sync with this file, and
 * with the doc, if the protocol changes.
 *
 * Interrupt is not a message: per the design doc (decided after the S1
 * spike, `docs/archive/learn-pyodide-spike.md`), interrupt is always "terminate the
 * worker and start a fresh one" on every platform, handled entirely by
 * `kernelClient.ts`. The worker never receives an interrupt message.
 */

import type { VizSpec } from '../viz/spec'

interface KernelInitMessage {
  type: 'init'
  /** Base URL the worker resolves `pyodide/` and `learn/` against (trailing slash optional). */
  baseUrl: string
}

export interface KernelExecMessage {
  type: 'exec'
  id: string
  ns: string
  code: string
}

export interface KernelTestMessage {
  type: 'test'
  id: string
  ns: string
  code: string
  tests: string
}

export interface KernelResetMessage {
  type: 'reset'
  ns: string
}

/**
 * v9 (design doc §11.3): runs `code` in namespace `ns` line by line under
 * `sys.settrace`, limited to the cell's own frames, and answers with one
 * `trace-result`. Output and errors arrive as `stream`/`error` messages with
 * the same id first, exactly as for `exec`.
 */
export interface KernelTraceMessage {
  type: 'trace'
  id: string
  ns: string
  code: string
  /** Steps to record before the cell is stopped and the result marked `truncated`. */
  maxSteps: number
}

export type KernelRequest =
  | KernelInitMessage
  | KernelExecMessage
  | KernelTestMessage
  | KernelResetMessage
  | KernelTraceMessage

export interface KernelReadyMessage {
  type: 'ready'
  pyodide: string
  numpy: string
  ms: number
}

export type KernelStreamName = 'stdout' | 'stderr'

interface KernelStreamMessage {
  type: 'stream'
  id: string
  name: KernelStreamName
  text: string
}

interface KernelDisplayMessage {
  type: 'display'
  id: string
  viz: VizSpec
}

/** A tensor-valued result, summarised for the shape badge and heatmap (design doc §11.3). */
export interface TensorInfo {
  shape: number[]
  /** As Python prints it, e.g. `torch.float32` (numpy arrays: `float64`). */
  dtype: string
  /** At most 8 × 8 values, rounded: a 0-d tensor is `[[v]]`, 1-D one row, 3-D+ its first 2-D slice. */
  preview: number[][]
}

export interface KernelResultMessage {
  type: 'result'
  id: string
  repr: string
  /** Present when the last expression's value is a tensor (v9, §11.3). */
  tensor?: TensorInfo
}

type TraceValueKind = 'number' | 'str' | 'list' | 'dict' | 'tensor' | 'other'

/** One variable's value at one trace step (design doc §11.3). */
export interface TraceValue {
  /** At most ~120 characters; lists/dicts summarised, big tensors as shape + dtype. */
  repr: string
  kind: TraceValueKind
  /** Tensors only. */
  shape?: number[]
}

export interface TraceStep {
  /** 1-based line in the cell's code that just ran. */
  line: number
  /** The variables of the frame that ran it (the cell, or a function the cell defines). */
  locals: Record<string, TraceValue>
}

export interface KernelTraceResultMessage {
  type: 'trace-result'
  id: string
  steps: TraceStep[]
  /** The notebook's variables before the cell ran, so a value left from an earlier run isn't shown as new. */
  before?: Record<string, TraceValue>
  /** The cell was stopped after `maxSteps` steps. */
  truncated: boolean
}

export interface KernelErrorMessage {
  type: 'error'
  id: string
  ename: string
  evalue: string
  traceback: string[]
}

export interface KernelDoneMessage {
  type: 'done'
  id: string
  ms: number
}

/** Why a check failed with an exception rather than a wrong answer: raised by the learner's code or by the hidden test. */
export interface KernelTestErrorInfo {
  ename: string
  evalue: string
  traceback: string[]
  stage: 'code' | 'test'
}

export interface KernelTestResultMessage {
  type: 'test-result'
  id: string
  passed: boolean
  message?: string
  /** Present when the failure was an exception (not a failed assert). */
  error?: KernelTestErrorInfo
  ms: number
}

export interface KernelResetDoneMessage {
  type: 'reset-done'
  ns: string
}

/**
 * Not in the design doc's happy-path table: posted only when `init` itself
 * fails (e.g. Pyodide/numpy failed to load), so the client has a way to
 * surface a hard failure instead of hanging forever waiting for `ready`.
 */
export interface KernelFatalMessage {
  type: 'fatal'
  message: string
}

/**
 * Non-fatal worker warnings (e.g. a staged file failed to load). Workers can't reach
 * Poutine's logger, so the client records these as runtime diagnostics.
 */
export interface KernelWarningMessage {
  type: 'warning'
  message: string
}

export type KernelResponse =
  | KernelWarningMessage
  | KernelReadyMessage
  | KernelStreamMessage
  | KernelDisplayMessage
  | KernelResultMessage
  | KernelErrorMessage
  | KernelDoneMessage
  | KernelTestResultMessage
  | KernelResetDoneMessage
  | KernelTraceResultMessage
  | KernelFatalMessage
