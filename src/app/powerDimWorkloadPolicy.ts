import type { IPadPowerDimEvent, IPadPowerDimState } from '../platform/powerDim'

type Listener = () => void

class PowerDimWorkloadPolicyStore {
  private state: IPadPowerDimState = 'active'
  private event: IPadPowerDimEvent | null = null
  private listeners = new Set<Listener>()

  getSnapshot() {
    return this.state
  }

  getEvent() {
    return this.event
  }

  setEvent(event: IPadPowerDimEvent) {
    this.event = event
    if (this.state !== event.state) {
      this.state = event.state
    }
    this.emit()
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }
}

export const powerDimWorkloadPolicy = new PowerDimWorkloadPolicyStore()
