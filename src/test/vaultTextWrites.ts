import { vi } from 'vitest'

// Text saves reach either writeFile or writeFileIfUnchanged. Tests that used to
// read only writeFile.mock.calls follow both, path and content, in call order.
type WriteSpy = {
  mock?: {
    calls?: ReadonlyArray<ReadonlyArray<unknown>>
    invocationCallOrder?: ReadonlyArray<number>
  }
  mockClear?: () => void
}

// writeFileIfUnchanged stays a plain function on MockedPoutineApi (it is optional on PoutineApi).
export type VaultTextWriteApi = {
  writeFile: unknown
  writeFileIfUnchanged?: unknown
}

function spyOf(fn: unknown): WriteSpy | null {
  if (typeof fn !== 'function' && (typeof fn !== 'object' || fn === null)) return null
  return fn as WriteSpy
}

function rows(api: VaultTextWriteApi): Array<{ order: number; args: [unknown, unknown] }> {
  const out: Array<{ order: number; args: [unknown, unknown] }> = []
  for (const fn of [spyOf(api.writeFile), spyOf(api.writeFileIfUnchanged)]) {
    const calls = fn?.mock?.calls
    if (!calls) continue
    const orders = fn.mock?.invocationCallOrder ?? []
    calls.forEach((args, index) => {
      out.push({ order: orders[index] ?? index, args: [args[0], args[1]] })
    })
  }
  out.sort((left, right) => left.order - right.order)
  return out
}

export function vaultTextWriteCalls(api: VaultTextWriteApi): Array<[unknown, unknown]> {
  return rows(api).map((row) => row.args)
}

export function vaultTextWriteOrders(api: VaultTextWriteApi): number[] {
  return rows(api).map((row) => row.order)
}

/** A text-write argument is a string. Other values are not file text. */
export function vaultText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function clearVaultTextWrites(api: VaultTextWriteApi): void {
  spyOf(api.writeFile)?.mockClear?.()
  spyOf(api.writeFileIfUnchanged)?.mockClear?.()
}

/** A spy whose calls are the text writes, so toHaveBeenCalledWith sees path and content. */
export function vaultTextWriteSpy(api: VaultTextWriteApi) {
  const fn = vi.fn()
  const calls = fn.mock.calls as Array<[unknown, unknown]>
  const orders = fn.mock.invocationCallOrder as number[]
  for (const row of rows(api)) {
    calls.push(row.args)
    orders.push(row.order)
  }
  return fn
}
