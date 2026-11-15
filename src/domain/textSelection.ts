export function selectedTextForEvent(target: EventTarget | null): string {
  const element = target instanceof HTMLElement ? target : null
  const input = element?.closest('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null
  if (input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
    return input.value.slice(input.selectionStart, input.selectionEnd).trim()
  }
  return window.getSelection()?.toString().trim() ?? ''
}
