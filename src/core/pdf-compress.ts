import { PDFArray, PDFDict, PDFName, PDFRawStream, type PDFObject } from '@cantoo/pdf-lib'
import { jpegChannels } from './image-meta.ts'
import { decodeWithCodec, encodeImage, resize, type Pixels } from './images.ts'
import { PartMissing } from './parts.ts'
import { openPdf } from './pdf-security.ts'

/**
 * Making a PDF smaller by re-encoding the pictures inside it.
 *
 * This is not what Ghostscript does. Ghostscript rebuilds the document: it
 * resamples every image, subsets the fonts to the glyphs actually used, and
 * rewrites the content streams. That gets more, and it is not available here,
 * because Ghostscript and MuPDF are both AGPL and this project is MIT. Nothing
 * permissively licensed does the whole job in a browser.
 *
 * What is left is still where nearly all of the weight is. A scanned document
 * is one large JPEG per page and almost nothing else, so re-encoding those is
 * most of what a compressor would have achieved anyway. A PDF that is only text
 * has no images to shrink and comes out the size it went in, which this reports
 * rather than hides: a progress bar that ends at "0% smaller" with no
 * explanation is worse than being told there was nothing to do.
 */

export interface CompressOptions {
  /**
   * JPEG quality for the re-encoded images, 1 to 100. Lower than the 80 a
   * standalone photo gets, because a scan is being read rather than looked at,
   * and because anything already in a PDF has usually been compressed once.
   */
  quality?: number
  /**
   * Cap on the longest side of any image, in pixels. A page scanned at 600 dpi
   * carries about four times the detail that printing it back at 150 dpi can
   * use, and shrinking it is worth more than any quality setting. Omit to
   * re-encode at the size the images already are.
   */
  maxSide?: number
}

export interface CompressReport {
  bytes: Uint8Array
  /** Size of the document before and after, so a caller can say what it saved. */
  before: number
  after: number
  /** Images found, and how many actually came out smaller and were replaced. */
  images: number
  replaced: number
  /**
   * Images left alone because nothing here can read them: fax, JBIG2 and
   * JPEG 2000, which are already compressed about as far as they go, and the
   * Flate images that are usually diagrams rather than photographs. The few
   * that would not come out the same are among them too.
   */
  skipped: number
}

/** The one image encoding this re-encodes: DCTDecode is a JPEG, byte for byte. */
const JPEG_FILTER = '/DCTDecode'

function entry(dict: PDFDict, key: string): PDFObject | undefined {
  return dict.lookup(PDFName.of(key))
}

/** The same for a filter and its settings, which can also be written as a list of one. */
function onlyEntry(dict: PDFDict, key: string): PDFObject | undefined {
  const value = entry(dict, key)
  return value instanceof PDFArray && value.size() === 1 ? value.lookup(0) : value
}

/**
 * How many channels to write this picture with again, which is as many as it
 * has. Null for one to leave exactly as it is.
 *
 * The document says what the numbers in a picture stand for, and it goes on
 * saying so. That works for as long as they mean nearly the same after they
 * have been through a photographic encoder.
 */
function channelsToWrite(stream: PDFRawStream): 1 | 3 | null {
  const { dict } = stream
  if (String(onlyEntry(dict, 'Filter')) !== JPEG_FILTER) return null
  // A stencil rather than a picture, one bit a pixel: an encoder for
  // photographs would both grow it and destroy it.
  if (String(entry(dict, 'ImageMask')) === 'true') return null
  // A /Mask that is a list drops the pixels whose numbers fall into a range,
  // and the numbers move a little here. One that is a stream is a stencil of
  // its own, which does not care what lies under it.
  if (entry(dict, 'Mask') instanceof PDFArray) return null
  // Numbers that are places in a list of colours: one off is another colour.
  const space = entry(dict, 'ColorSpace')
  if (space instanceof PDFArray && String(space.lookup(0)) === '/Indexed') return null

  const channels = jpegChannels(stream.getContents())
  if (channels === 1) return 1
  // Four are the inks of a print, which the decoder here cannot read.
  if (channels !== 3) return null
  // A JPEG keeps colours as brightness and two differences. This says that one
  // does not, and says it to whoever reads the document, not to the decoder.
  const settings = onlyEntry(dict, 'DecodeParms')
  const unmixed = settings instanceof PDFDict && String(entry(settings, 'ColorTransform')) === '0'
  return unmixed ? null : 3
}

function clamp(quality: number): number {
  if (!Number.isFinite(quality) || quality < 1 || quality > 100) {
    throw new Error('quality must be a number from 1 to 100')
  }
  return Math.round(quality)
}

/**
 * Re-encode the images in a PDF and hand back the smaller document.
 *
 * Every image is kept unless the new one is genuinely smaller, so a document
 * whose pictures are already tighter than this can make them comes back
 * unchanged rather than larger, which is the failure mode of every compressor
 * that trusts its own settings.
 */
export async function compressPdf(
  file: Uint8Array,
  options: CompressOptions = {},
): Promise<CompressReport> {
  const quality = clamp(options.quality ?? 55)
  const { maxSide } = options
  if (maxSide !== undefined && (!Number.isFinite(maxSide) || maxSide < 1)) {
    throw new Error('the longest side must be a whole number of pixels, 1 or more')
  }

  const pdf = await openPdf(file)
  let images = 0
  let replaced = 0
  let skipped = 0

  for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue
    const { dict } = object
    if (String(entry(dict, 'Subtype')) !== '/Image') continue
    images++
    const channels = channelsToWrite(object)
    if (channels === null) {
      skipped++
      continue
    }

    const original = object.getContents()
    let pixels: Pixels
    try {
      // A PDF reader pays no attention to the EXIF orientation of a picture.
      // Whoever put a sideways photo on the page has turned the page, or the
      // picture on it.
      pixels = await decodeWithCodec(original, 'jpeg', { asStored: true })
    } catch (failure) {
      // Nothing has been tried yet when the decoder itself is what is missing,
      // and "already as small as it gets" would be an answer to that.
      if (failure instanceof PartMissing) throw failure
      // A JPEG this cannot read is one to leave exactly as it is.
      skipped++
      continue
    }

    // A document that gives its picture another size than the picture has is
    // read differently by everyone who opens it, and is no place to guess.
    if (
      pixels.width !== Number(String(entry(dict, 'Width'))) ||
      pixels.height !== Number(String(entry(dict, 'Height')))
    ) {
      skipped++
      continue
    }

    const longest = Math.max(pixels.width, pixels.height)
    const scaled =
      maxSide !== undefined && longest > maxSide
        ? resize(pixels, pixels.width >= pixels.height ? { width: maxSide } : { height: maxSide })
        : pixels

    const rewritten = await encodeImage(scaled, {
      format: 'jpeg',
      quality,
      grey: channels === 1,
    })
    if (rewritten.length >= original.length) continue

    // The dictionary describes the bytes, so it has to describe the new ones.
    // What their numbers stand for is the same as before, so /ColorSpace and
    // /Decode stay: a scan can well be saved as its own negative, or as the
    // black ink of a print, and called plain colours it would come out reversed.
    dict.set(PDFName.of('Width'), pdf.context.obj(scaled.width))
    dict.set(PDFName.of('Height'), pdf.context.obj(scaled.height))
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'))
    dict.delete(PDFName.of('DecodeParms'))
    pdf.context.assign(ref, PDFRawStream.of(dict, rewritten))
    replaced++
  }

  const rebuilt = await pdf.save()
  // Writing the document back out costs a few bytes of its own, so a file with
  // nothing worth re-encoding comes out of the save fractionally larger than it
  // went in. Handing that back would make this the one kind of compressor that
  // is worse than doing nothing, so the original wins whenever it is smaller.
  const bytes = rebuilt.length < file.length ? rebuilt : file
  return { bytes, before: file.length, after: bytes.length, images, replaced, skipped }
}

/* ------------------------------------------------------------ to a limit --- */

/**
 * The settings to try, in the order to try them. The first two only re-encode;
 * past that the pictures start losing pixels as well, because below about 45
 * the artefacts show up faster than the file shrinks and shrinking the image
 * itself buys more.
 */
const LADDER: readonly CompressOptions[] = [
  { quality: 75 },
  { quality: 60 },
  { quality: 45, maxSide: 2200 },
  { quality: 35, maxSide: 1700 },
  { quality: 30, maxSide: 1200 },
  { quality: 25, maxSide: 900 },
]

export interface FitReport extends CompressReport {
  /** False when even the harshest setting could not get under the limit. */
  fits: boolean
  /** What it took, so the caller can say what the file cost to get there. */
  used: CompressOptions
}

/**
 * Squeeze a document until it is under a size limit, which is the thing every
 * upload form asks for and no compressor takes as an instruction: a visa portal
 * wants 500KB, a court filing wants 5MB, and a slider marked "medium" is a
 * guess that has to be repeated until it lands.
 *
 * Each attempt starts from the original file rather than the last attempt, so a
 * document that needs four tries is compressed once, not four times over.
 * A file that is already small enough is handed straight back untouched.
 *
 * Where nothing gets it under the limit, the smallest attempt comes back with
 * `fits: false` rather than an error: a file that is close is still worth
 * having, and only the caller knows whether close is good enough.
 */
export async function compressToFit(
  file: Uint8Array,
  maxBytes: number,
  options: { quality?: number; maxSide?: number } = {},
): Promise<FitReport> {
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new Error('the size limit must be a whole number of bytes, 1 or more')
  }
  if (file.length <= maxBytes) {
    return {
      bytes: file,
      before: file.length,
      after: file.length,
      images: 0,
      replaced: 0,
      skipped: 0,
      fits: true,
      used: {},
    }
  }

  // A ceiling given by the caller applies to every rung, so "no wider than
  // 1500px, and under 2MB" is one request rather than two.
  const rungs = LADDER.map((rung) => ({
    quality:
      options.quality === undefined ? rung.quality : Math.min(rung.quality!, options.quality),
    ...(options.maxSide === undefined && rung.maxSide === undefined
      ? {}
      : { maxSide: Math.min(options.maxSide ?? Infinity, rung.maxSide ?? Infinity) }),
  }))

  let best: FitReport | null = null
  for (const rung of rungs) {
    const report = await compressPdf(file, rung)
    const attempt: FitReport = { ...report, fits: report.after <= maxBytes, used: rung }
    if (attempt.fits) return attempt
    if (best === null || attempt.after < best.after) best = attempt
    // Nothing left to shrink: every image was one this cannot read, so the
    // remaining rungs would do the same work for the same result.
    if (report.replaced === 0) break
  }
  return best!
}
