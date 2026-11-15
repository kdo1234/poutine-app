import type { JsonSchema } from './chatToolDefinitions'

/** Returns the first schema mismatch, or null when `value` matches. */
export function checkJsonSchema(schema: JsonSchema, value: unknown, path = '$'): string | null {
  if (schema.enum && !schema.enum.includes(String(value))) {
    if (typeof value !== 'string' || !schema.enum.includes(value)) {
      return `${path} must be one of ${schema.enum.join(', ')}`
    }
  }
  if (schema.type) {
    const typeError = checkType(schema.type, value, path)
    if (typeError) return typeError
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) return `${path} is too short`
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${path} is too long`
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return `${path} has the wrong format`
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return `${path} is below ${schema.minimum}`
    if (schema.maximum !== undefined && value > schema.maximum) return `${path} is above ${schema.maximum}`
  }
  if (Array.isArray(value) && schema.items) {
    for (let index = 0; index < value.length; index += 1) {
      const itemError = checkJsonSchema(schema.items, value[index], `${path}[${index}]`)
      if (itemError) return itemError
    }
  }
  if (schema.type === 'object' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (record[key] === undefined) return `${path}.${key} is required`
    }
    const properties = schema.properties ?? {}
    for (const [key, propertyValue] of Object.entries(record)) {
      const propertySchema = properties[key]
      if (!propertySchema) {
        if (schema.additionalProperties === false) return `${path}.${key} is not a property of this tool`
        continue
      }
      const propertyError = checkJsonSchema(propertySchema, propertyValue, `${path}.${key}`)
      if (propertyError) return propertyError
    }
  }
  return null
}

function checkType(type: JsonSchema['type'], value: unknown, path: string): string | null {
  if (type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return `${path} must be an object`
    return null
  }
  if (type === 'string') return typeof value === 'string' ? null : `${path} must be a string`
  if (type === 'boolean') return typeof value === 'boolean' ? null : `${path} must be a boolean`
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value) ? null : `${path} must be an integer`
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value) ? null : `${path} must be a number`
  if (type === 'array') return Array.isArray(value) ? null : `${path} must be an array`
  return null
}
