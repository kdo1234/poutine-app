export function browserClipScreenshotAssetPaths(noteId: string, basename: string) {
  return {
    fullMarkdownPath: `${basename}.webp`,
    thumbMarkdownPath: `${basename}_thumb.webp`,
    fullVaultPath: `note/assets/${noteId}/${basename}.webp`,
    thumbVaultPath: `note/assets/${noteId}/${basename}_thumb.webp`,
  }
}
