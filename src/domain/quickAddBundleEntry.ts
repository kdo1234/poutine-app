import { captureQuickAddNames, readCaptureQuickAdd, type CaptureQuickAddRequest } from './captureQuickAdd'
import { decodeJsonOrThrow, isBoolean, isOptional, isRecordAs, isShape, isString } from './jsonDecode'

/**
 * The JavaScriptCore entry of the one quick-add reader (docs/quick-add-design.md, unit 7):
 * scripts/build-quick-add-bundle.mjs bundles this file and its imports into
 * PoutineQuickAddBundle.generated.swift, and PoutineCapture `QuickAddReader` calls
 * `globalThis.PoutineQuickAdd` for a native capture (src/domain/captureQuickAdd.ts). Requests and
 * results cross as JSON text.
 */
const isRequest = isShape<CaptureQuickAddRequest>({
  text: isString,
  today: isString,
  spoken: isOptional(isBoolean),
  people: isOptional(isRecordAs<Record<string, string>>),
})

const poutineQuickAdd = {
  version: 2,
  /** `{ text, today, spoken? }` → the names the processor resolves (a JSON string array). */
  namesJson(json: string): string {
    return JSON.stringify(captureQuickAddNames(decodeJsonOrThrow(json, isRequest)))
  },
  /** `{ text, today, spoken?, people? }` → `{ title, dueDate?, urgent, tags, assignees }`. */
  readJson(json: string): string {
    return JSON.stringify(readCaptureQuickAdd(decodeJsonOrThrow(json, isRequest)))
  },
}

;(globalThis as { PoutineQuickAdd?: typeof poutineQuickAdd }).PoutineQuickAdd = poutineQuickAdd
