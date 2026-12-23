/**
 * Decoding images inside a browser.
 *
 * The browser already has decoders for more formats than any library here
 * ships, they are native code rather than WebAssembly, and createImageBitmap
 * runs them off the main thread. So it goes first, and the WebAssembly
 * decoders are the fallback for what this particular browser cannot read -
 * JPEG XL outside Safari, AVIF on anything old enough - and for what a canvas
 * cannot give back as it was.
 */
import { canvasIsExact, CanvasHidden, CanvasTooSmall, pixelsFrom, SLIGHT } from './canvas.ts'
import {
  decodeInSrgb,
  hasTransparency,
  isImageFormat,
  needsSafari,
  sniff,
  type Pixels,
  type SourceFormat,
} from './images.ts'
import { PartMissing } from './parts.ts'

/**
 * SVG has no pixels until something decides how big to draw it, and
 * createImageBitmap refuses one that does not say. An <img> applies the same
 * sizing rules a page would, so it answers with the size the file asks for.
 */
async function decodeVector(bytes: Uint8Array, type: string): Promise<Pixels> {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch((refused: unknown) => {
      throw refusal('svg', refused)
    })
    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
      throw new Error('this SVG has no width and height, so there is no size to convert it at')
    }
    return pixelsFrom(image, image.naturalWidth, image.naturalHeight)
  } finally {
    URL.revokeObjectURL(url)
  }
}

const MIME_FOR_SNIFF: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  jxl: 'image/jxl',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  ico: 'image/x-icon',
  heic: 'image/heic',
  svg: 'image/svg+xml',
}

/**
 * For the formats that only a browser reads, its refusal is the last word, and
 * it says "The source image could not be decoded" about a sound photo as well.
 */
function refusal(format: SourceFormat, cause: unknown): Error {
  const name = format.toUpperCase()
  return new Error(
    needsSafari(format)
      ? `this ${name} could not be opened here. Safari reads ${name}: open this page there, ` +
          'or save the picture as JPEG or PNG first'
      : `this ${name} could not be read: it is damaged, cut short, or in a variant ` +
          'this browser does not handle',
    { cause },
  )
}

/**
 * A canvas keeps every colour multiplied by how solid it is, in whole numbers.
 * The clearer a pixel, the less of its colour can be told when it is read back,
 * and of one that is entirely clear there is none left. A guard that puts its
 * changes back on the canvas costs that a second time, with an alpha of its own.
 */
function isSame(own: Pixels, drawn: Pixels): boolean {
  if (own.width !== drawn.width || own.height !== drawn.height) return false
  for (let at = 0; at < own.data.length; at++) {
    const spoiled = 128 / own.data[at | 3]! + 128 / drawn.data[at | 3]!
    const slack = at % 4 === 3 ? SLIGHT : SLIGHT + spoiled
    if (Math.abs(own.data[at]! - drawn.data[at]!) > slack) return false
  }
  return true
}

export async function decodeImage(bytes: Uint8Array): Promise<Pixels> {
  const format = sniff(bytes)
  if (format === null) {
    throw new Error('this file is not an image, or not one of the kinds read here')
  }
  const type = MIME_FOR_SNIFF[format] ?? 'application/octet-stream'
  if (format === 'svg') return decodeVector(bytes, type)

  let drawn: Pixels
  try {
    // "from-image" is the default and is what makes a sideways phone photo come
    // out the right way up: the EXIF orientation tag is applied to the pixels
    // here, because no format this writes to has anywhere to carry it onward.
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type }), {
      imageOrientation: 'from-image',
    })
    try {
      drawn = pixelsFrom(bitmap, bitmap.width, bitmap.height)
    } finally {
      bitmap.close()
    }
  } catch (refused) {
    // A canvas that is too small is a real answer, not a reason to try again in
    // WebAssembly, which would run out of memory more slowly.
    if (refused instanceof CanvasTooSmall) throw refused
    if (isImageFormat(format)) return decodeInSrgb(bytes, format)
    throw refused instanceof CanvasHidden ? refused : refusal(format, refused)
  }

  if (!isImageFormat(format) || (canvasIsExact() && !hasTransparency(drawn))) return drawn
  // The codec has every bit of it. The browser knows more ways to say which
  // colours are meant, so where the two disagree by more than a canvas can
  // spoil, the browser is right.
  try {
    const own = await decodeInSrgb(bytes, format)
    return isSame(own, drawn) ? own : drawn
  } catch (failure) {
    if (failure instanceof PartMissing) throw failure
    return drawn
  }
}
