import { type ObjectFieldSchema } from '../domain/objectSchemas'

/** A mic on text and long text unless the TOML says `dictation = false`. A date, select or checkbox never has one. */
export function formDictation(field: ObjectFieldSchema): boolean {
  return field.ui.dictation !== false && (field.ui.control === 'text' || field.ui.control === 'textarea') && !field.format
}
