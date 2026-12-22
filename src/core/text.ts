/**
 * The first `length` units of a text, without half a character at the end.
 *
 * A JavaScript string counts in UTF-16 units, and every emoji is two of them.
 * A cut that falls between the two keeps the first, which is not a character:
 * a terminal, a browser and a file system each show a replacement mark for it.
 */
export function start(text: string, length: number): string {
  return text.slice(0, length).replace(/[\ud800-\udbff]$/, '')
}
