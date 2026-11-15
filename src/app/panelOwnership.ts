export function ownerPanelIdFromEventTarget(target: EventTarget | null): string | undefined {
  return target instanceof Element
    ? target.closest<HTMLElement>('[data-panel-id]')?.dataset.panelId
    : undefined
}

