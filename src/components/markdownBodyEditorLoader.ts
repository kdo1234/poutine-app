import { lazyModule } from '../domain/lazyModule'

export const loadMarkdownBodyEditor = lazyModule(() => import('./MarkdownBodyEditor'))

export function preloadMarkdownBodyEditor() {
  void loadMarkdownBodyEditor()
}
