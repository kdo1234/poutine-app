export function touchEvent(type: string, touch: { clientX: number; clientY: number }) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { configurable: true, value: [touch] })
  Object.defineProperty(event, 'changedTouches', { configurable: true, value: [touch] })
  return event
}
