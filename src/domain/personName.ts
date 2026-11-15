/** The display name of a person, first then last, with empty parts dropped. */
export function personNameFromParts(firstName: string, lastName: string) {
  return [firstName, lastName].map((part) => part.trim()).filter(Boolean).join(' ')
}
