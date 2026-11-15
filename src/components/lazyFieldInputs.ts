import type { ComponentProps } from 'react'
import type { SchemaFieldInput as SchemaFieldInputComponent } from './SchemaFieldInput'
import type { MultiObjectReferenceInput as MultiObjectReferenceInputComponent } from './ObjectReferenceControls'
import { preloadableLazy } from './preloadableLazy'

/**
 * Object editor field inputs (schema field inputs with their date/enum/reference pickers,
 * and the multi-reference people input) load as a separate chunk (startup bundle budget,
 * tests/perf/bundleBudget.perf.test.ts): they only render inside object panels, which are
 * lazy chunks themselves. `main.tsx` preloads them with the everyday object panels when the
 * app goes idle, after which they mount synchronously; `useObjectFieldRenderers` renders
 * them inside a Suspense boundary.
 */
export const SchemaFieldInput = preloadableLazy<ComponentProps<typeof SchemaFieldInputComponent>>('SchemaFieldInput', async () => (await import('./SchemaFieldInput')).SchemaFieldInput)
export const MultiObjectReferenceInput = preloadableLazy<ComponentProps<typeof MultiObjectReferenceInputComponent>>('MultiObjectReferenceInput', async () => (await import('./ObjectReferenceControls')).MultiObjectReferenceInput)

export function preloadFieldInputs() {
  return Promise.all([SchemaFieldInput.preload(), MultiObjectReferenceInput.preload()])
}
