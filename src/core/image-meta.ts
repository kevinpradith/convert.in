/**
 * What an image file says about itself that a decoder throws away: which way up
 * it is, how big it is meant to be, and which colours its numbers stand for.
 *
 * All of it is read from the bytes without decoding a pixel. A JPEG that goes
 * into a PDF untouched never passes through a decoder, so this is the only
 * place its EXIF orientation and its resolution can be learned.
 */
import type { ImageFormat } from './images.ts'

/** How the pixels are stored relative to how they should be shown. */
export interface ImageMeta {
  /**
   * The EXIF orientation tag, 1 to 8. 1 means the pixels are already the right
   * way up, and is what an image without the tag gets.
   */
  orientation: number
  /** Pixels per inch the file claims, or null when it makes no claim. */
  dpi: number | null
}

const UPRIGHT: ImageMeta = { orientation: 1, dpi: null }

/** A quarter turn the picture needs, clockwise, for the orientations that are one. */
export function turnFor(orientation: number): 0 | 90 | 180 | 270 {
  // 5 to 8 are the four that also mirror. The mirroring is dropped here, and
  // the caller decides whether to redraw those properly or leave them be.
  if (orientation === 3 || orientation === 4) return 180
  if (orientation === 6 || orientation === 5) return 90
  if (orientation === 8 || orientation === 7) return 270
  return 0
}

/** True for the four orientations that mirror as well as turn. */
export function isMirrored(orientation: number): boolean {
  return orientation === 2 || orientation === 4 || orientation === 5 || orientation === 7
}

function big16(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0)
}

function big32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] ?? 0) * 0x1000000 +
      ((bytes[at + 1] ?? 0) << 16) +
      ((bytes[at + 2] ?? 0) << 8) +
      (bytes[at + 3] ?? 0)) >>>
    0
  )
}

/** A number of so many bytes with the smallest of them first. */
export function little(bytes: Uint8Array, at: number, length: number): number {
  let value = 0
  for (let next = at + length - 1; next >= at; next--) value = value * 0x100 + (bytes[next] ?? 0)
  return value
}

export function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length))
}

/** A dpi is only believable if it is a positive, finite, not-absurd number. */
function believable(dpi: number): number | null {
  return Number.isFinite(dpi) && dpi >= 1 && dpi <= 20_000 ? Math.round(dpi) : null
}

/* ---------------------------------- PNG ---------------------------------- */

/**
 * The chunks of a PNG that come before the pixels. They are walked rather than
 * searched for, so a name that happens to appear inside compressed pixels is
 * not mistaken for the real one.
 */
function* pngChunks(bytes: Uint8Array): Generator<{ name: string; data: Uint8Array }> {
  let at = 8
  while (at + 8 <= bytes.length) {
    const name = ascii(bytes, at + 4, 4)
    if (name === 'IDAT' || name === 'IEND') return
    // Length, name, payload, CRC. A corrupt length can point past the end of
    // the file, which leaves the payload short and ends the walk.
    const end = at + 8 + big32(bytes, at)
    yield { name, data: bytes.subarray(at + 8, end) }
    at = end + 4
  }
}

/** PNG states its resolution in pixels per metre, in a pHYs chunk. */
function pngMeta(bytes: Uint8Array): ImageMeta {
  for (const { name, data } of pngChunks(bytes)) {
    if (name !== 'pHYs' || data.length !== 9) continue
    // Unit 0 means the numbers are only a ratio, with no real-world size.
    if (data[8] !== 1) break
    return { orientation: 1, dpi: believable(big32(data, 0) * 0.0254) }
  }
  return UPRIGHT
}

/* ---------------------------------- TIFF --------------------------------- */

/**
 * Walk the first IFD of a TIFF header for the three tags that matter, which is
 * all EXIF is at this depth. Returns nothing rather than throwing on anything
 * malformed: a photo with a damaged EXIF block is still a photo.
 */
function tiffMeta(bytes: Uint8Array, start: number): ImageMeta {
  const order = ascii(bytes, start, 2)
  if (order !== 'II' && order !== 'MM') return UPRIGHT
  const u16 = (at: number) => (order === 'II' ? little(bytes, at, 2) : big16(bytes, at))
  const u32 = (at: number) => (order === 'II' ? little(bytes, at, 4) : big32(bytes, at))

  if (u16(start + 2) !== 42) return UPRIGHT
  const ifd = start + u32(start + 4)
  if (ifd + 2 > bytes.length) return UPRIGHT
  const count = u16(ifd)

  let orientation = 1
  let resolution: number | null = null
  let unit = 2 // 2 is inches, and is the default the spec gives.

  for (let index = 0; index < count; index++) {
    const entry = ifd + 2 + index * 12
    if (entry + 12 > bytes.length) break
    const tag = u16(entry)
    const value = entry + 8
    if (tag === 0x0112) orientation = u16(value)
    else if (tag === 0x0128) unit = u16(value)
    else if (tag === 0x011a) {
      // A RATIONAL never fits in the four bytes of the entry, so those bytes
      // are an offset to the numerator and denominator.
      const at = start + u32(value)
      const denominator = u32(at + 4)
      if (denominator !== 0) resolution = u32(at) / denominator
    }
  }

  if (orientation < 1 || orientation > 8) orientation = 1
  const dpi = resolution === null ? null : believable(unit === 3 ? resolution * 2.54 : resolution)
  return { orientation, dpi }
}

/* ---------------------------------- JPEG --------------------------------- */

/** The marker segments of a JPEG that come before the pixels. */
function* jpegSegments(bytes: Uint8Array): Generator<{ marker: number; data: Uint8Array }> {
  let at = 2
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!
    // Any number of these may stand in front of a marker, to fill up space.
    if (marker === 0xff) {
      at++
      continue
    }
    // Start of scan: everything past here is compressed pixels.
    if (marker === 0xda || marker === 0xd9) return
    const length = big16(bytes, at + 2)
    if (length < 2) return
    yield { marker, data: bytes.subarray(at + 4, at + 2 + length) }
    at += 2 + length
  }
}

/**
 * JFIF's density and EXIF's orientation. EXIF wins on resolution where both are
 * present, because a camera or scanner writes EXIF and the JFIF block is
 * usually a default nobody set.
 */
function jpegMeta(bytes: Uint8Array): ImageMeta {
  let jfifDpi: number | null = null
  let exif: ImageMeta | null = null

  for (const { marker, data } of jpegSegments(bytes)) {
    if (marker === 0xe0 && ascii(data, 0, 5) === 'JFIF\0') {
      // "JFIF\0", then a two-byte version, then the units and the two densities.
      const units = data[7]
      const density = big16(data, 8)
      if (units === 1) jfifDpi = believable(density)
      else if (units === 2) jfifDpi = believable(density * 2.54)
    } else if (marker === 0xe1 && ascii(data, 0, 6) === 'Exif\0\0') {
      exif = tiffMeta(data, 6)
    }
  }

  if (exif === null) return { orientation: 1, dpi: jfifDpi }
  return { orientation: exif.orientation, dpi: exif.dpi ?? jfifDpi }
}

/**
 * How many numbers a JPEG keeps for a pixel: 1 for greys, 3 for colours, 4 for
 * inks. Null when the file never gets as far as saying.
 */
export function jpegChannels(bytes: Uint8Array): number | null {
  for (const { marker, data } of jpegSegments(bytes)) {
    // The start of a frame, which has thirteen markers. The three left out of
    // the run are two kinds of table and one that was never defined.
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (frame) return data[5] ?? null
  }
  return null
}

/* ---------------------------------- WebP --------------------------------- */

/** A WebP is one chunk after another, each padded to an even length it does not count. */
function* webpChunks(bytes: Uint8Array): Generator<{ name: string; data: Uint8Array }> {
  let at = 12
  while (at + 8 <= bytes.length) {
    const length = little(bytes, at + 4, 4)
    yield { name: ascii(bytes, at, 4), data: bytes.subarray(at + 8, at + 8 + length) }
    at += 8 + length + (length % 2)
  }
}

/** Two of the marks in the first byte of a VP8X chunk. */
const MOVES = 0x02
const MAY_BE_CLEAR = 0x10

/** One picture out of an animation, and its place on the whole of it. */
export interface Frame {
  /** The picture as a WebP of its own. */
  still: Uint8Array
  x: number
  y: number
  /** The size of the animation, which a frame does not have to fill. */
  width: number
  height: number
}

/**
 * What an animated WebP shows first, or null for one that does not move.
 *
 * A frame holds the same chunks as a still picture, behind its place and its
 * size, so it is one again once it has the start of a file. RFC 9649, 2.7.1.1.
 */
export function firstFrame(bytes: Uint8Array): Frame | null {
  let whole: Uint8Array | undefined
  for (const { name, data } of webpChunks(bytes)) {
    if (name === 'VP8X' && (data[0] ?? 0) & MOVES) whole = data
    if (name !== 'ANMF' || whole === undefined || data.length < 16) continue

    const still = new Uint8Array(30 + data.length - 16)
    const view = new DataView(still.buffer)
    still.set(new TextEncoder().encode('RIFF----WEBPVP8X'))
    view.setUint32(4, still.length - 8, true)
    view.setUint32(16, 10, true)
    still[20] = MAY_BE_CLEAR
    // Both write a size as one less than it is, in three bytes a side.
    still.set(data.subarray(6, 12), 24)
    still.set(data.subarray(16), 30)

    return {
      still,
      x: little(data, 0, 3) * 2,
      y: little(data, 3, 3) * 2,
      width: little(whole, 4, 3) + 1,
      height: little(whole, 7, 3) + 1,
    }
  }
  return null
}

/* --------------------------------- colours -------------------------------- */

/**
 * A profile longer than one segment holds is cut up, and each piece says which
 * one it is and how many there are. One that is missing spoils the rest.
 */
function jpegProfile(bytes: Uint8Array): Uint8Array | null {
  const pieces: Uint8Array[] = []
  let count = 0
  for (const { marker, data } of jpegSegments(bytes)) {
    if (marker !== 0xe2 || ascii(data, 0, 12) !== 'ICC_PROFILE\0') continue
    pieces[data[12]! - 1] = data.subarray(14)
    count = data[13]!
  }
  const whole = Array.from({ length: count }, (_, index) => pieces[index])
  if (count === 0 || whole.includes(undefined)) return null
  return joined(whole as Uint8Array[])
}

function joined(pieces: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    whole.set(piece, at)
    at += piece.length
  }
  return whole
}

/** The largest profile anybody means. Past it a small file is unpacking to fill the memory. */
const MAX_PROFILE = 4 * 1024 * 1024

/** A PNG packs its profile the way it packs its pixels. */
async function pngProfile(bytes: Uint8Array): Promise<Uint8Array | null> {
  for (const { name, data } of pngChunks(bytes)) {
    if (name !== 'iCCP') continue
    // A name, a zero to end it, one byte for the only packing there is, the profile.
    const packed = new Blob([data.slice(data.indexOf(0) + 2)])
    const unpacked = packed.stream().pipeThrough(new DecompressionStream('deflate')).getReader()
    const pieces: Uint8Array[] = []
    let size = 0
    while (size <= MAX_PROFILE) {
      // A damaged one is no profile, and the picture is worth having without it.
      const next = await unpacked.read().catch(() => null)
      if (next === null) return null
      if (next.done) return joined(pieces)
      pieces.push(next.value)
      size += next.value.length
    }
    await unpacked.cancel()
    return null
  }
  return null
}

function webpProfile(bytes: Uint8Array): Uint8Array | null {
  for (const { name, data } of webpChunks(bytes)) if (name === 'ICCP') return data
  return null
}

/** What the boxes of one name hold, out of boxes laid end to end. */
function* boxes(bytes: Uint8Array, name: string): Generator<Uint8Array> {
  let at = 0
  while (at + 8 <= bytes.length) {
    const size = big32(bytes, at)
    if (ascii(bytes, at + 4, 4) === name) yield bytes.subarray(at + 8, at + size)
    // Two sizes too small to be one stand for "to the end of the file" and "the
    // size is written elsewhere". Only the box with the pixels has use for them.
    if (size < 8) return
    at += size
  }
}

/** An AVIF is boxes inside boxes, and the profile lies among the properties of its pictures. */
function avifProfile(bytes: Uint8Array): Uint8Array | null {
  for (const meta of boxes(bytes, 'meta')) {
    for (const properties of boxes(meta.subarray(4), 'iprp')) {
      for (const list of boxes(properties, 'ipco')) {
        for (const colour of boxes(list, 'colr')) {
          if (['prof', 'rICC'].includes(ascii(colour, 0, 4))) return colour.subarray(4)
        }
      }
    }
  }
  return null
}

/* --------------------------------- public -------------------------------- */

/**
 * Read what the file says about its own orientation and resolution. Formats
 * this does not parse, and files that say nothing, come back as upright with
 * no resolution, which is the honest answer rather than a guessed one.
 */
export function readImageMeta(bytes: Uint8Array): ImageMeta {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegMeta(bytes)
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return pngMeta(bytes)
  return UPRIGHT
}

/**
 * The colour profile a picture carries, or null when it carries none. JPEG XL
 * is not looked into: its decoder follows the profile by itself.
 */
export async function readProfile(
  bytes: Uint8Array,
  format: ImageFormat,
): Promise<Uint8Array | null> {
  switch (format) {
    case 'jpeg':
      return jpegProfile(bytes)
    case 'png':
      return pngProfile(bytes)
    case 'webp':
      return webpProfile(bytes)
    case 'avif':
      return avifProfile(bytes)
    case 'jxl':
      return null
  }
}
