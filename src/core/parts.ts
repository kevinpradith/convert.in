/**
 * The page arrives in parts. The tools, the codecs and pdf.js are each fetched
 * when somebody first needs them, and a part can fail to come: the network is
 * gone, or a newer version has been published and the files this page was built
 * with went with the old one.
 *
 * Every library words that its own way, or keeps it to itself, and none of them
 * can know that the file somebody just picked has nothing to do with it. So the
 * places that fetch a part go through here, and all of them say the same thing.
 */
export class PartMissing extends Error {
  constructor(cause: unknown) {
    super(
      'a part of convert.in could not be loaded: check the connection and try again, ' +
        'or reload the page',
      { cause },
    )
  }
}

export async function part<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (cause) {
    throw new PartMissing(cause)
  }
}

/**
 * For a file that a library is going to fetch by itself, and would not say
 * anything useful about: find out beforehand whether it can be had. It is read
 * to the end, so that the library then finds it in the browser's cache.
 */
export function fetchPart(url: string): Promise<void> {
  return part(async () => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    await response.arrayBuffer()
  })
}
