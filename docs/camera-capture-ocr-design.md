# Camera capture and OCR

Take photos with the camera on iOS, iPadOS or the Mac, keep them as page images in a source, and read
their text on the device with Apple Vision and, on the Mac, a local Ollama vision model. A photo taken
from the chat composer is the same source, linked to its chat.

Status: shipped 2026-11-13 (CAM-1 to CAM-8). See "Verification" and "Known gaps" at the end.

## Decisions

| # | Decision | Choice |
| --- | --- | --- |
| D1 | Chat photos and the Sources list | One list. A source made in a chat is an ordinary source with `chatId`; its row shows "From chat ▸ <title>", the source filter has "From chats", and **Keep as source** clears `chatId` so deleting the chat (D5 of the chat design) no longer deletes it. |
| D2 | Image source model | Every image source is a list of pages. A single photo is a one-page source. No separate "scan" media type. |
| D3 | Existing image sources | Clean break (STORE-6, PROD-2): image sources use pages only. No migration, no fallback reader of `assetPath` for images. |
| D4 | Image format | JPEG, quality 0.85, longest edge at most 4096 px, orientation applied to the pixels, every EXIF tag dropped (no GPS). HEIC is converted, because Chromium cannot show it. |
| D5 | OCR engines | Apple Vision on every device; a local Ollama vision model on the Mac as a second pass. No Tesseract. |
| D6 | Where Vision runs | On the device that captures the page, in the same save that creates the page. A page saved without text (no recognizer on that device, or a failure) has `ocrStatus = "pending"` and the Mac extraction queue reads it. |
| D7 | Where Ollama runs | The Mac source text extraction queue, automatically for every page whose Vision run is done, when `ocr.ollamaEnabled` is on and the model is installed. Model setting `ocr.ollamaModel`, default `qwen2.5vl:7b`. |
| D8 | Disagreement | When the Ollama text and the Vision text are less than `ocr.agreementThreshold` (default 0.7) similar, the page keeps the Vision text and gets `ocrStatus = "review"`. The panel shows "Review: the engines disagree" and a per-page Vision/Ollama toggle. |
| D9 | Chat model input | A model that sees images gets every page image, counted against the attachment limit in pages; past the limit, and for a model without vision, it gets the stored page text. Vision never runs twice for a stored page. |
| D10 | Mac capture window | A separate narrow window docked to the left or right edge of the main window's display, full work-area height, always on top. Live preview not mirrored, large shutter button below it, Space to capture, auto-capture after the page is still for 1 s (on by default, device-local), a camera picker (Continuity Camera included), document mode (edge detection + perspective correction) on by default. |
| D11 | More pages | After each photo the capture UI shows the page, a strip of thumbnails so far, and **Add page** (default, Space), **Retake**, **Done**, **Cancel**. Done makes one source. iOS document mode uses Apple's document camera, which loops pages itself. |
| D12 | Ollama host | Only a loopback Ollama host runs OCR without asking. A non-loopback host sends page images off the device, so it needs the existing off-device consent (SEC-9). |

## Data model (CAM-1)

The source kind gets a `pages` field, a structured list like Paper's `paperRows`. One entry per page:

```toml
[[pages]]
id = "pg_8f3k2m"          # stable, generated; the file names derive from it
width = 2480
height = 3508
ocrStatus = "done"       # pending | done | empty | failed | review
ocrEngine = "apple-vision" # or "ollama:qwen2.5vl:7b"; the engine whose text is chosen
ocrReason = ""           # a failure or review sentence, else absent
```

Files beside the source, under its asset folder `assets/<sourceId>/`:

```
<pageId>.jpg        the page image (D4)
<pageId>.md         the chosen text for the page
<pageId>.ocr.json   every engine run, newest last:
                          { "runs": [ { "engine", "model", "at", "text", "markdown",
                                        "blocks": [ { "text", "box": {x,y,w,h} (0..1, top-left origin), "confidence" } ] } ] }
```

- Paths are derived from the page id, never stored (one fact, one place). The order of `pages` is the
  page order; reorder and delete edit the list only.
- `readableText` is the chosen page texts joined under `## Page N` headings (one page: no heading),
  placed through `placeExtractedText`, so a long scan keeps a prefix and the whole text in the sidecar.
  `extractionStatus` summarises the pages: `done` when every page is done or empty, `partial` while any
  is pending, `review` folds into done for search.
- Merge (SYNC-1, SYNC-2): `pages` merges by page id through the one merge engine. A page deleted on one
  device and re-read on another stays deleted; a field changed on both sides takes the later `ocrStatus`
  write by the existing timestamp rule. The capture device writes Vision text in the creating save, so
  a page has at most one Vision write and the Mac only adds Ollama runs (D6, D7).
- `pageCount` (already a read-model column) is the number of pages for an image source.
- The image source's thumbnail is page 1.

## Capture (CAM-2, CAM-3, CAM-4)

One platform method returns captured pages; every destination takes the same result:

```ts
capturePages(request: { mode: 'photo' | 'document'; purpose: 'chat' | 'source' | 'note' | 'quickEntry' })
  => Promise<{ pages: CapturedPage[] } | { cancelled: true }>
type CapturedPage = { bytes: Uint8Array; width: number; height: number; mimeType: 'image/jpeg' }
```

- iOS: `PoutineImage.capturePages`. `document` presents `VNDocumentCameraViewController` and returns
  every scanned page; `photo` presents the camera (`UIImagePickerController`) for one page, and the shared
  review UI (D11) asks for the next one.
- Mac: the docked capture window (D10). The requesting window's promise resolves when the capture window
  finishes; main relays the pages and never keeps them. Video permission is granted to the app's own
  main frame only; the in-app browser keeps its prompt (SEC-1). The app needs
  `com.apple.security.device.camera` and `NSCameraUsageDescription`.
- Document mode on the Mac: the speech helper's `correctDocument` command finds the page rectangle
  (`VNDetectRectanglesRequest`) and straightens it (`CIPerspectiveCorrection`); no rectangle found
  returns the photo unchanged.
- The review UI (`CapturePagesReview`) is one shared component for the Mac window and the iOS photo loop.

Entry points: the chat attach menu (Take Photo…, and Scan Document… on iOS), the Sources list's add
menu (From Camera…), Quick Entry (camera button), and the note editor's attach sheet (Mac gains Camera).

## OCR (CAM-2, CAM-5)

`recognizeImageText` returns structure, not only lines:

```ts
type RecognizedPage = { engine: 'apple-vision'; text: string; markdown: string; blocks: OcrBlock[] }
```

- Swift: `VisionTextRecognizer.recognizePage(imageData:)` uses `RecognizeDocumentsRequest` (paragraphs,
  lists, tables become Markdown) where available (iOS 26, macOS 26) and `VNRecognizeTextRequest` lines
  elsewhere, with automatic language detection. Exposed by the Mac speech helper and `PoutineImage`.
- Capture-time OCR runs inside the save that creates the pages (D6).
- The Mac extraction queue (`electron/sourceTextExtractionQueue.ts`) handles image sources: pages with
  `ocrStatus = "pending"` get Vision; done pages without an Ollama run get Ollama when D7 allows. Each
  page write is one vault write-queue job (STORE-9).
- Ollama: `POST /api/generate` with the page image and a fixed transcription prompt ("Transcribe all
  text in this image as Markdown. Output only the text."), temperature 0, through the existing Ollama
  owner (`src/services/ollamaResidency.ts` and its callers decide the host and residency).
- Similarity (D8): word-level normalized Levenshtein ratio over lower-cased, whitespace-collapsed words,
  in a new domain module (ocrAgreement).
- Re-run OCR on a page appends a run; the panel toggle picks which run's text is chosen.

## Settings

`settings/ocr.settings.toml`: `ocrOllamaEnabled` (boolean, default true), `ocrOllamaModel` (text,
default `qwen2.5vl:7b`), `ocrAgreementThreshold` (number 0.5–0.95, default 0.7). Settings ▸ AI ▸ Text
recognition shows them, with the model's state and an Install Model button (desktop only). Device-local:
`capture.dockSide` (`left` | `right`, default `right`), `capture.autoCapture` (default true),
`capture.documentMode` (default true), `capture.cameraId`.

## Work items

| Item | Scope | Tier |
| --- | --- | --- |
| CAM-1 | `pages` field, files, merge, `readableText` join, page store helpers, image intake and chat attachments as one-page sources, chat model input (D9) | strongest |
| CAM-2 | Swift: `recognizePage` with blocks and Markdown, `correctDocument`, iOS `capturePages`, platform contract, Vision tests on rendered images | middle |
| CAM-3 | Mac capture window, video permission, entitlement, auto-capture detector, `CapturePagesReview` | middle |
| CAM-4 | Entry points, iOS photo loop, source panel pages (thumbnails, add, reorder, delete, re-run, engine toggle), From chat tag, filter, Keep as source | middle |
| CAM-5 | Capture-time OCR, extraction queue for pages, Ollama pass, agreement, settings, extraction tests | strongest |
| CAM-6 | Integration: real Vision on fixture images through the queue, the Electron app and the iOS simulator | coordinator |

Principles touched: STORE-1, STORE-6, STORE-9, KIND-1, KIND-2, SYNC-1, SYNC-2, APP-1, APP-3, UI-1,
UI-2, UI-5, SEC-1, SEC-9, PROD-1, TEST-1.

## Verification (2026-11-13)

- Swift: `PoutineTextRecognitionTests` (19) run real Vision on images rendered in the test: lines,
  paragraphs, a table, EXIF orientation 6, a blank page, box positions, the rectifier on a skewed page,
  and the encoder (metadata dropped, 4096 px edge, orientation baked).
- Electron: `electron/pageOcrRealVision.test.ts` reads a rendered page through the built speech helper
  and the extraction queue (it skips when the helper build is older than its Swift sources). Its
  vitest project, `native-vision`, prepares Vision for that helper in a globalSetup before the run
  (scripts/lib/speechHelperGlobalSetup.mjs), outside the tests' 30 s: a helper whose compiled models
  macOS dropped spends 28-55 s compiling them on its first page (docs/native-contracts.md,
  `prepareRecognition`), and the tests cover reading a page, not that compile.
- The real Mac app on a temporary vault: a dropped PNG became a one-page JPEG source with Vision text in
  the same save, `<pageId>.md` and `<pageId>.ocr.json` beside it; Re-run with Ollama (gemma4:12b) added
  a run and chose it on agreement; a new page got its Ollama pass from the background queue, which
  corrected Vision's "GREEN VALLET FHRI" to "GREEN VALLEY FARM".
- Live Ollama reading of the rendered page: gemma4:12b and mistral-small3.1 both exact (similarity 1.0).
- iPhone simulator: Sources + opens Import File / Take Photo / Scan Document; Take Photo with no camera
  shows "Couldn't open the camera".

## Known gaps

- The Mac capture window has not been opened against a real camera: the first use asks macOS for
  camera access, which the person grants. Its layout, docking and auto-capture are unit tested.
- The default model `qwen2.5vl:7b` is not installed on the development Mac; any installed vision model
  works (set it in Text recognition), and the live test `electron/ollamaPageOcrLive.test.ts` runs only
  when the configured model is present.
- iPhone and iPad have no Text recognition settings UI (the mobile AI settings group is empty); they use
  the synced values.
- `read_source` reads a page whose stored text is empty with Vision again.
- The capture window can flicker once when it opens on the other side (fixed for requests that carry the
  stored side; main still remembers its own last side).
