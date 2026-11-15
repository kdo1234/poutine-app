/** The image files a note body references in its own asset folder: every bare image source,
 *  and the full image an inline thumbnail links to (`[![Image](x_thumb.webp)](x.webp)`). */
export function extractMarkdownAssetFilenames(body: string): string[] {
  const filenames = new Set<string>()
  const add = (raw: string | undefined) => {
    const src = ((raw ?? '').split(' ')[0] ?? '').trim()
    if (src && !src.includes('/') && !/^(?:https?:|data:|file:|blob:)/iu.test(src)) filenames.add(src)
  }
  for (const match of body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)) add(match[1])
  for (const match of body.matchAll(/\[!\[[^\]]*\]\(([^)]+)\)\]\(([^)]*)\)/gu)) {
    add(match[1])
    add(match[2])
  }
  return Array.from(filenames)
}

/** A note image file copied from one note's asset folder into another's. */
export type NoteAssetMove = {
  fromNoteId: string
  toNoteId: string
  filename: string
}
