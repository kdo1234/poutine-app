import type { LayoutLintIgnore } from '../support/layoutLint'

/**
 * Known desktop layout-lint exceptions, each with the reason it is not a regression. Shared
 * by the layout-lint e2e (layout-lint.e2e.ts) and the random UI walk (agent-walk.e2e.ts).
 */
export const desktopLayoutLintExceptions: LayoutLintIgnore[] = [
  { kind: 'overlap', name: 'Note outline', reason: 'the note outline affordance floats in the editor\'s top-left gutter, above the first line (N1 Notes-style editor); it never covers text' },
  { kind: 'occluded', selector: 'workspace-tab-list', name: /^Resize workspace groups/u, reason: 'a tab scrolled part-way out of its group\'s tab strip ends under the neighbouring group\'s resizer; the strip scrolls it into view' },
  { kind: 'overlap', selector: 'multiline-textarea', name: /^(?:Expand|Collapse) text area$/u, reason: 'a long text area\'s Expand/Collapse button sits inside the field\'s top-right corner, in the right padding the text area keeps free for its buttons (reference-picker.css .dictatable-control .multiline-textarea), so it never covers text' },
  { kind: 'truncated', selector: 'transcript-readable-text', reason: 'a collapsed transcript shows a fixed-height preview; Expand transcript beside it shows the rest' },
]
