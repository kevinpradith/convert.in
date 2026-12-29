import { explain } from './pdf-errors.ts'

/**
 * Work through a pile of files without letting one of them decide for the rest.
 *
 * A folder of forty where the third is damaged still holds thirty-nine good
 * ones, and "this PDF is damaged" said over the whole pile leaves somebody
 * opening files one at a time to find out which one was meant. So every file
 * gets its turn, one after another, and what comes back says what went wrong
 * with which: a line per reason with the names it is about, so twenty photos
 * nothing here can open are one line rather than twenty.
 *
 * Null when everything worked. A file on its own is not named, because it is
 * the only one there is.
 *
 * The list is walked as it stands, so a file put at its end meanwhile gets its
 * turn as well.
 */
export async function eachFile<T>(
  files: readonly T[],
  name: (file: T, index: number) => string,
  work: (file: T, index: number) => Promise<void>,
): Promise<string | null> {
  const failed = new Map<string, string[]>()
  for (const [index, file] of files.entries()) {
    try {
      await work(file, index)
    } catch (failure) {
      const reason = explain(failure)
      failed.set(reason, [...(failed.get(reason) ?? []), name(file, index)])
    }
  }
  if (failed.size === 0) return null
  return [...failed]
    .map(([reason, names]) => (files.length === 1 ? reason : `${names.join(', ')}: ${reason}`))
    .join('\n  ')
}
