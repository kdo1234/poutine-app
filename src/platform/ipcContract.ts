/**
 * The IPC channel table's building blocks (X#8, R14, SEC-1). Each renderer -> main channel is
 * one row of src/platform/ipcChannels.ts: its kind (an `invoke` answered by `ipcMain.handle`, or
 * a `message` sent to `ipcMain.on`), one runtime validator per argument, and its result type,
 * written once. The preload's `invokeIpc` takes its argument and result types from the row, and
 * main's `createTrustedIpcMain` (electron/trustedIpc.ts) runs the row's validators on every call
 * before the handler, so no handler trusts a type annotation for what a window sent.
 */
import { CodedError } from '../domain/errorText/errorCore'
import { ipcErrorText } from '../domain/errorText/ipc'

/** Returns `value` as a T, or throws the `ipc.bad-argument` coded error naming `at`. */
export type IpcValidator<T> = (value: unknown, at: string) => T

/** `v.optional(x)`: the argument may be left out. */
export type IpcOptionalValidator<T> = IpcValidator<T | undefined> & { readonly optional: true }

type ValidatorOutput<V> = V extends IpcValidator<infer T> ? T : never
/** The argument tuple; a trailing run of optional validators gives optional elements. */
type ValidatorArgs<A extends readonly unknown[]> = A extends readonly [infer Head, ...infer Rest]
  ? Head extends IpcOptionalValidator<infer T>
    ? [arg?: T, ...ValidatorArgs<Rest>]
    : [ValidatorOutput<Head>, ...ValidatorArgs<Rest>]
  : []

export type IpcInvokeSpec<A extends unknown[], R> = {
  readonly kind: 'invoke'
  readonly args: readonly IpcValidator<unknown>[]
  /** Type-only: the argument tuple and the answer. */
  readonly types?: { args: A; result: R }
}

export type IpcMessageSpec<A extends unknown[], R> = {
  readonly kind: 'message'
  readonly args: readonly IpcValidator<unknown>[]
  /** Type-only: the argument tuple and a sync message's `returnValue`. */
  readonly types?: { args: A; result: R }
}

type IpcChannelSpec = IpcInvokeSpec<unknown[], unknown> | IpcMessageSpec<unknown[], unknown>
export type IpcChannelTable = Readonly<Record<string, IpcChannelSpec>>

/** An invoke channel answering R: `invoke<R>()(v.string, v.optional(v.number))`. */
export function invoke<R>() {
  return <A extends readonly IpcValidator<unknown>[]>(...args: A): IpcInvokeSpec<ValidatorArgs<A>, R> => ({ kind: 'invoke', args })
}

/** A send / sendSync channel; R is a sync message's `returnValue` (void for a plain send). */
export function message<R = void>() {
  return <A extends readonly IpcValidator<unknown>[]>(...args: A): IpcMessageSpec<ValidatorArgs<A>, R> => ({ kind: 'message', args })
}

/**
 * X#8 gap 3: a main -> renderer event, one row of src/platform/ipcEvents.ts. Type-only: its
 * payload tuple, which main's `sendIpcEvent` (electron/ipcEvents.ts) sends and the preload's
 * `onIpcEvent` listens for, so a sender and a listener that disagree do not type-check.
 */
export type IpcEventSpec<A extends unknown[]> = {
  readonly kind: 'event'
  readonly types?: { args: A }
}
export type IpcEventTable = Readonly<Record<string, IpcEventSpec<unknown[]>>>

/** An event carrying the payload tuple A: `event<[root: string, health: VaultCommitHealth]>()`. */
export function event<A extends unknown[] = []>(): IpcEventSpec<A> {
  return { kind: 'event' }
}

type SpecTypes<S> = S extends { readonly types?: infer T } ? NonNullable<T> : never
export type IpcChannelsOfKind<T extends IpcChannelTable, K extends IpcChannelSpec['kind']> = {
  [C in keyof T & string]: T[C]['kind'] extends K ? C : never
}[keyof T & string]
export type IpcArgsOf<T extends IpcChannelTable, C extends keyof T> = SpecTypes<T[C]> extends { args: infer A extends unknown[] } ? A : never
export type IpcResultOf<T extends IpcChannelTable, C extends keyof T> = NonNullable<T[C]['types']>['result']

function ipcBadArgument(at: string, expected: string): CodedError {
  return new CodedError('ipc.bad-argument', ipcErrorText['ipc.bad-argument'], { cause: new Error(`${at}: expected ${expected}`) })
}

const check = <T>(expected: string, test: (value: unknown) => boolean): IpcValidator<T> => (value, at) => {
  if (!test(value)) throw ipcBadArgument(at, expected)
  return value as T
}

const isPlainObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value) && !ArrayBuffer.isView(value)

/** A validator that checks a container but not what it holds (`object`, `array`, `unknown`, a record or array of unknown). */
type IpcUncheckedMark = { readonly unchecked?: true }
const unchecked = <F extends IpcValidator<unknown>>(validate: F, inner?: IpcValidator<unknown>): F =>
  inner === undefined || isUncheckedIpcValidator(inner) ? Object.assign(validate, { unchecked: true as const }) : validate

/** True for a validator that only checks a container: the X#8 shape gate refuses one as a row argument unless allowlisted with a reason. */
export function isUncheckedIpcValidator(validate: IpcValidator<unknown>): boolean {
  return (validate as IpcUncheckedMark).unchecked === true
}

type IsOptionalKey<T, K extends keyof T> = Partial<Pick<T, K>> extends Pick<T, K> ? true : false
/** One validator per key of T and no other: an optional key takes `v.optional(...)`. */
export type IpcShapeFields<T> = {
  [K in keyof T]-?: IsOptionalKey<T, K> extends true ? IpcOptionalValidator<Exclude<T[K], undefined>> : IpcValidator<T[K]>
}

/**
 * The argument validators. `shape<T>()({...})` lists a validator for every key of T (tsc
 * refuses a missing or extra one) and refuses a key T lacks at run time. `object<T>()`,
 * `array<T>()` and `unknown` check the container only (see isUncheckedIpcValidator).
 */
export const v = {
  string: check<string>('a string', (value) => typeof value === 'string'),
  number: check<number>('a number', (value) => typeof value === 'number' && !Number.isNaN(value)),
  boolean: check<boolean>('a boolean', (value) => typeof value === 'boolean'),
  bytes: check<Uint8Array>('bytes', (value) => value instanceof Uint8Array),
  unknown: unchecked(((value: unknown) => value) as IpcValidator<unknown>),
  object: <T extends object>() => unchecked(check<T>('an object', isPlainObject)),
  array: <T extends readonly unknown[]>() => unchecked(check<T>('an array', Array.isArray)),
  oneOf: <const L extends readonly (string | number | boolean)[]>(...literals: L) =>
    check<L[number]>(`one of ${literals.join(', ')}`, (value) => literals.includes(value as L[number])),
  /** A string literal union, every member listed once: `literals<Decision>()({ keep: true, drop: true })`. */
  literals: <T extends string>() => (members: Record<T, true>): IpcValidator<T> =>
    check<T>(`one of ${Object.keys(members).join(', ')}`, (value) => typeof value === 'string' && Object.hasOwn(members, value)),
  /** A string the type guard accepts: `is('an object kind', isObjectKind)`. */
  is: <T extends string>(expected: string, guard: (value: string) => value is T): IpcValidator<T> =>
    check<T>(expected, (value) => typeof value === 'string' && guard(value)),
  optional: <T>(inner: IpcValidator<T>): IpcOptionalValidator<T> =>
    unchecked(Object.assign((value: unknown, at: string) => (value === undefined ? undefined : inner(value, at)), { optional: true as const }), inner),
  nullable: <T>(inner: IpcValidator<T>): IpcValidator<T | null> => unchecked((value: unknown, at: string) => (value === null ? null : inner(value, at)), inner),
  arrayOf: <T>(inner: IpcValidator<T>): IpcValidator<T[]> => unchecked((value: unknown, at: string) => {
    if (!Array.isArray(value)) throw ipcBadArgument(at, 'an array')
    return value.map((item, index) => inner(item, `${at}[${index}]`))
  }, inner),
  /** A string-keyed record whose every value passes `inner`. */
  record: <T>(inner: IpcValidator<T>): IpcValidator<Record<string, T>> => unchecked((value: unknown, at: string) => {
    if (!isPlainObject(value)) throw ipcBadArgument(at, 'an object')
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) inner(item, `${at}.${key}`)
    return value as Record<string, T>
  }, inner),
  /** The first member that passes; a discriminated union lists one `shape` per variant. */
  union: <A extends readonly IpcValidator<unknown>[]>(...members: A): IpcValidator<ValidatorOutput<A[number]>> => (value, at) => {
    for (const member of members) {
      try {
        return member(value, at) as ValidatorOutput<A[number]>
      } catch {
        // best-effort: not this member: try the next.
      }
    }
    throw ipcBadArgument(at, `one of its ${members.length} forms`)
  },
  /**
   * An operation id (PV1): no whitespace, at most 160 characters, so a log keeps the value.
   * The preload mints one per invoke; it is not a channel argument.
   */
  opId: check<string>('an operation id', (value) => typeof value === 'string' && isIpcOpId(value)),
  /** Every key of T checked, and a key T lacks refused. */
  shape: <T extends object>() => (fields: IpcShapeFields<T>): IpcValidator<T> => (value, at) => {
    if (!isPlainObject(value)) throw ipcBadArgument(at, 'an object')
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record)) if (!Object.hasOwn(fields, key)) throw ipcBadArgument(`${at}.${key}`, 'no such field')
    for (const [key, field] of Object.entries(fields) as [string, IpcValidator<unknown>][]) field(record[key], `${at}.${key}`)
    return value as T
  },
}

/** No whitespace, 1 to 160 characters. The same test PV1 uses to keep a safe-key value. */
const ipcOpIdPattern = /^\S{1,160}$/u

function isIpcOpId(value: string): boolean {
  return ipcOpIdPattern.test(value)
}

/**
 * `{ op }` and nothing else. A longer object, or an id PV1 would not keep, is not an envelope:
 * it stays a channel argument and fails the row like any other extra.
 */
function ipcOpEnvelope(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1 || keys[0] !== 'op' || typeof record.op !== 'string' || !isIpcOpId(record.op)) return undefined
  return record.op
}

function validatorAccepts(validate: IpcValidator<unknown>, value: unknown, at: string): boolean {
  try {
    validate(value, at)
    return true
  } catch {
    // best-effort: the leading value is not this argument, so it may be the envelope
    return false
  }
}

function validateRow(spec: IpcChannelSpec, channel: string, args: readonly unknown[]): unknown[] {
  if (args.length > spec.args.length) throw ipcBadArgument(`${channel} argument ${spec.args.length}`, `at most ${spec.args.length} arguments`)
  return spec.args.map((validate, index) => validate(args[index], `${channel} argument ${index}`))
}

/**
 * A leading `{ op }` is the invoke envelope, not a channel argument. It is peeled when the
 * list is exactly one longer than the row. A call that left off an optional argument is
 * shorter than that, so the same object is peeled only when the row's first validator
 * rejects it: a real argument that is itself `{ op }` still validates.
 */
function shouldPeelIpcOp(spec: IpcChannelSpec, channel: string, args: readonly unknown[]): boolean {
  if (args.length === spec.args.length + 1) return true
  const first = spec.args[0]
  if (args.length > spec.args.length || first === undefined) return false
  return !validatorAccepts(first, args[0], `${channel} argument 0`)
}

/** Runs `channel`'s validators over what a window sent; more arguments than the row lists is malformed too. */
export function validateIpcArgs(
  table: IpcChannelTable,
  channel: string,
  args: readonly unknown[],
  peeled?: { op?: string },
): unknown[] {
  const spec = table[channel]
  if (!spec) throw ipcBadArgument(channel, 'a channel in the IPC table')
  const op = ipcOpEnvelope(args[0])
  if (op !== undefined && shouldPeelIpcOp(spec, channel, args)) {
    const validated = validateRow(spec, channel, args.slice(1))
    if (peeled) peeled.op = op
    return validated
  }
  return validateRow(spec, channel, args)
}
