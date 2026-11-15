

/** A project with children cannot be deleted. Return keeps "Move children up" (choice 0). */
export function moveProjectChildrenOffer(name: string) {
  return {
    title: `Can't delete "${name}"`,
    message: `Can't delete "${name}"`,
    choices: ['Move children up'],
    defaultChoice: 0,
    cancelTitle: 'Cancel',
  }
}
