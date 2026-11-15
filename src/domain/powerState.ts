/** Where this device's power is coming from. Unknown does not count as AC. */
export type PowerSource = 'ac' | 'battery' | 'unknown'

type PowerListener = (source: PowerSource) => void

let source: PowerSource = 'unknown'
const listeners = new Set<PowerListener>()

/** The source the platform bridge last reported. */
export function currentPowerSource(): PowerSource {
  return source
}

/** Record a host power source. Listeners run only when it changes. */
export function noteHostPower(next: PowerSource) {
  if (next === source) return
  source = next
  for (const listener of listeners) listener(source)
}

export function subscribePowerSource(listener: PowerListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function resetPowerSourceForTests() {
  noteHostPower('unknown')
}
