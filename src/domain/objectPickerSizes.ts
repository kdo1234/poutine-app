/**
 * The named result sizes of every object picker and picker search (N10, R9b): how many rows a
 * picker asks its search for. A picker passes a name from this table to `useObjectPickerSearch`
 * (src/components/objectPicker.ts) or reads its size here; it never writes a number of its own
 * (the `object-picker-owner` concern, docs/ui-component-strategy.md "Object Picker").
 */
export const objectPickerSizes = {
  /** A schema reference field and a reference set (`DynamicPickerInput`, `MultiObjectReferenceInput`). */
  referencePicker: 25,
  /** The chat composer's context picker, per kind. */
  chatContext: 25,
  /** The note editor's caret `[[` search. */
  objectLink: 8,
  /** The note editor toolbar's "Object link" picker (a scrolling list). */
  toolbarObjectLink: 60,
  /** The command palette's object rows. */
  palette: 12,
  /** The command palette's recent objects (empty query). */
  paletteRecent: 8,
  /** The command palette's semantic matches. */
  paletteSemantic: 8,
  /** The command palette's browser-history rows. */
  paletteHistory: 6,
  /** A read-model title lookup (exact and fuzzy title candidates). */
  titleLookup: 20,
  /** The web clipper's people search. */
  clipPeople: 20,
  /** A uniqueness check: two rows tell one match from an ambiguous name. */
  uniqueProbe: 2,
  /** The quick-add field's `@` person and `^` project popup. */
  quickAdd: 8,
} as const

export type ObjectPickerSize = keyof typeof objectPickerSizes
