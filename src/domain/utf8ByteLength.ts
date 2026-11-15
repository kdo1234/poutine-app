/** `text`'s UTF-8 byte length, counted up to just past `limit` (a caller only asks whether it is
 *  over the limit, so a huge text is not walked to its end). */
export function utf8ByteLength(text: string, limit: number) {
  let bytes = 0
  for (let index = 0; index < text.length && bytes <= limit; index += 1) {
    const unit = text.charCodeAt(index)
    if (unit < 0x80) bytes += 1
    else if (unit < 0x800) bytes += 2
    else if (unit >= 0xd800 && unit <= 0xdbff) bytes += 4
    else if (unit >= 0xdc00 && unit <= 0xdfff) bytes += 0
    else bytes += 3
  }
  return bytes
}
