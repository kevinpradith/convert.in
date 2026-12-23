import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PDFDocument,
  PDFName,
  PDFStream,
  type PDFContext,
  type PDFRawStream,
} from '@cantoo/pdf-lib'
import { jpegChannels, readImageMeta } from '../src/core/image-meta.ts'
import { decodeWithCodec, encodeImage, type Pixels } from '../src/core/images.ts'
// Tells the codecs that they are on a disk here, not on a web server.
import '../src/core/images-node.ts'
import { imagesToPdf } from '../src/core/images-to-pdf.ts'
import { compressPdf, compressToFit } from '../src/core/pdf-compress.ts'
import { onlyPicture, withOrientation, withSegment } from './fixtures.ts'

/* ---------- documents with one picture in them ---------- */

const WIDTH = 320
const HEIGHT = 240

/**
 * A picture with a colour of its own in every quarter, so that one that was
 * turned gives itself away, and enough grain for a compressor to work on.
 */
async function photo(grey: boolean): Promise<Uint8Array> {
  const quarters = [
    [200, 40, 30],
    [40, 160, 60],
    [120, 60, 190],
    [230, 220, 210],
  ]
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const colour = quarters[(x < WIDTH / 2 ? 0 : 1) + (y < HEIGHT / 2 ? 0 : 2)]!
      const grain = ((x * 7 + y * 13) % 9) - 4
      const [red, green, blue] = grey ? [colour[0]!, colour[0]!, colour[0]!] : colour
      data.set([red! + grain, green! + grain, blue! + grain, 255], (y * WIDTH + x) * 4)
    }
  }
  return encodeImage({ data, width: WIDTH, height: HEIGHT }, { format: 'jpeg', quality: 95, grey })
}

/** A page with this JPEG on it, and more said about it than that it is one. */
async function page(
  jpeg: Uint8Array,
  say: (context: PDFContext) => Record<string, unknown> = () => ({}),
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const image = await pdf.embedJpg(jpeg)
  await image.embed()
  const { dict } = pdf.context.lookup(image.ref, PDFStream)
  for (const [key, value] of Object.entries(say(pdf.context))) {
    dict.set(PDFName.of(key), pdf.context.obj(value as never))
  }
  pdf.addPage([WIDTH, HEIGHT]).drawImage(image, { x: 0, y: 0, width: WIDTH, height: HEIGHT })
  return pdf.save()
}

/** What a reader of the document gets out of it: the numbers as they are stored. */
function stored(picture: PDFRawStream): Promise<Pixels> {
  return decodeWithCodec(picture.getContents(), 'jpeg', { asStored: true })
}

function entry({ dict }: PDFRawStream, key: string): string {
  return String(dict.lookup(PDFName.of(key)))
}

/** Everything the document says about its picture, but for how the bytes are packed. */
function said({ dict }: PDFRawStream): string[] {
  const packing = ['/Length', '/Filter', '/DecodeParms']
  return dict
    .entries()
    .filter(([key]) => !packing.includes(String(key)))
    .map(([key, value]) => `${key} ${value}`)
    .sort()
}

/** The average of a patch in the middle of every quarter, which the grain drops out of. */
function middles({ data, width, height }: Pixels): number[] {
  const side = 36
  return [0, 1, 2, 3].flatMap((quarter) => {
    const left = Math.round((((quarter % 2) * 2 + 1) * width) / 4) - side / 2
    const top = Math.round(((Math.floor(quarter / 2) * 2 + 1) * height) / 4) - side / 2
    const sum = [0, 0, 0]
    for (let y = top; y < top + side; y++) {
      for (let x = left; x < left + side; x++) {
        for (const channel of [0, 1, 2]) sum[channel]! += data[(y * width + x) * 4 + channel]!
      }
    }
    return sum.map((total) => Math.round(total / side ** 2))
  })
}

/** Compress it, and nothing about the picture may have changed but its size in bytes. */
async function assertKept(document: Uint8Array, what: string): Promise<void> {
  const report = await compressPdf(document)
  assert.equal(report.replaced, 1, `${what}: written again`)
  const before = await onlyPicture(document)
  const after = await onlyPicture(report.bytes)
  assert.deepEqual(said(after), said(before), what)
  assert.deepEqual(
    [entry(after, 'Filter'), entry(after, 'DecodeParms')],
    ['/DCTDecode', 'undefined'],
  )
  assert.equal(jpegChannels(after.getContents()), jpegChannels(before.getContents()), what)
  const want = middles(await stored(before))
  const got = middles(await stored(after))
  const off = Math.max(...got.map((value, at) => Math.abs(value - want[at]!)))
  assert.ok(off <= 3, `${what}: ${off} levels off, ${got} instead of ${want}`)
}

/* ---------- what stays the way it is ---------- */

test('what a document says about its picture still holds after compressing', async () => {
  const colours = await photo(false)
  const greys = await photo(true)
  assert.deepEqual([jpegChannels(colours), jpegChannels(greys)], [3, 1])

  await assertKept(await page(colours), 'plain colours')
  await assertKept(await page(greys), 'plain greys')
  await assertKept(
    await page(greys, () => ({ Decode: [1, 0] })),
    'a scan saved as its own negative',
  )
  await assertKept(
    await page(colours, () => ({ Decode: [1, 0, 1, 0, 1, 0] })),
    'a photo saved as its own negative',
  )
  await assertKept(
    await page(greys, (context) => {
      const tint = context.obj({ FunctionType: 2, Domain: [0, 1], C0: [1], C1: [0], N: 1 })
      return { ColorSpace: ['Separation', 'Black', 'DeviceGray', context.register(tint)] }
    }),
    'the black ink of a print',
  )
  for (const [jpeg, N] of [
    [greys, 1],
    [colours, 3],
  ] as const) {
    await assertKept(
      await page(jpeg, (context) => {
        const profile = context.register(context.flateStream(new Uint8Array(200), { N }))
        return { ColorSpace: ['ICCBased', profile] }
      }),
      `${N} channels in the colours of a profile`,
    )
  }
  // The usual way to say that greys are greys, which only means something for colours.
  await assertKept(
    await page(greys, () => ({ Filter: ['DCTDecode'], DecodeParms: [{ ColorTransform: 0 }] })),
    'a filter and its settings in lists of one',
  )
})

test('a photo that lies on its side in a document stays the way it lies', async () => {
  const colours = await photo(false)
  for (let orientation = 1; orientation <= 8; orientation++) {
    const document = await page(withOrientation(colours, orientation))
    await assertKept(document, `orientation ${orientation}`)
  }
})

test('a picture that would not come out the same is left alone', async () => {
  const colours = await photo(false)
  const greys = await photo(true)
  const left = {
    'places in a list of colours': await page(greys, (context) => ({
      ColorSpace: ['Indexed', 'DeviceRGB', 255, context.register(context.stream('x'.repeat(768)))],
    })),
    'numbers that stand for a hole': await page(colours, (context) => ({
      Mask: context.register(context.obj([250, 255, 250, 255, 250, 255])),
    })),
    'a stencil': await page(greys, () => ({ ImageMask: true })),
    'colours that are not mixed': await page(colours, () => ({
      DecodeParms: { ColorTransform: 0 },
    })),
    'another size than it has': await page(colours, () => ({ Width: WIDTH / 2 })),
  }
  for (const [what, document] of Object.entries(left)) {
    const { images, replaced, skipped, bytes } = await compressPdf(document)
    assert.deepEqual([images, replaced, skipped], [1, 0, 1], what)
    assert.ok(bytes === document, `${what}: the very same file`)
  }
})

test('the channels of a JPEG are read from its frame and from nothing else', async () => {
  const jpeg = withOrientation(await photo(true), 6)
  // Tables, which can stand in front of the frame and have markers next to its own.
  for (const marker of [0xc4, 0xc8, 0xcc]) {
    assert.equal(jpegChannels(withSegment(jpeg, marker, Buffer.alloc(20, 7))), 1)
  }
  // Padding, which can stand in front of any marker.
  const padded = Buffer.concat([jpeg.subarray(0, 2), Buffer.alloc(3, 0xff), jpeg.subarray(2)])
  assert.equal(jpegChannels(padded), 1)
  assert.equal(readImageMeta(padded).orientation, 6)
  assert.equal(jpegChannels(jpeg.subarray(0, 30)), null, 'cut off before it says')
})

/* ---------- how small it gets ---------- */

test('compressing re-encodes the pictures and leaves everything else alone', async () => {
  const pixels = { width: 600, height: 400, data: new Uint8ClampedArray(600 * 400 * 4) }
  for (let at = 0; at < pixels.data.length; at += 4) {
    pixels.data[at] = (at / 4) % 256
    pixels.data[at + 1] = 140
    pixels.data[at + 2] = 200
    pixels.data[at + 3] = 255
  }
  const scan = await imagesToPdf([await encodeImage(pixels, { format: 'jpeg', quality: 95 })])

  const smaller = await compressPdf(scan, { quality: 40 })
  assert.equal(smaller.images, 1)
  assert.equal(smaller.replaced, 1)
  assert.ok(smaller.after < smaller.before / 2, `expected less than half, got ${smaller.after}`)
  assert.equal((await PDFDocument.load(smaller.bytes)).getPageCount(), 1)

  // Capping the long side is worth more than any quality setting on a scan.
  const capped = await compressPdf(scan, { maxSide: 200 })
  assert.ok(capped.after < smaller.after)
  const picture = await onlyPicture(capped.bytes)
  const { width, height } = await stored(picture)
  assert.deepEqual([width, height], [200, 133])
  assert.deepEqual([entry(picture, 'Width'), entry(picture, 'Height')], ['200', '133'])

  // Bigger than before is no reason to write it.
  const again = await compressPdf(smaller.bytes, { quality: 95 })
  assert.deepEqual([again.replaced, again.skipped], [0, 0])

  const plain = await PDFDocument.create()
  plain.addPage()
  // Said about any document, not only about one that has a picture in it.
  await assert.rejects(compressPdf(await plain.save(), { quality: 0 }), /1 to 100/)
  await assert.rejects(compressPdf(scan, { maxSide: 0 }), /1 or more/)
})

/**
 * The complaint this answers: a portal wants the file under 500KB and every
 * compressor offers "low, medium, high" instead, so the settings get guessed at
 * until one of them lands.
 */
test('compressing to a limit keeps trying until the file is under it', async () => {
  // Noise, because a smooth gradient compresses so well that the first rung
  // would meet any limit and the ladder would never be exercised.
  const pixels = { width: 900, height: 700, data: new Uint8ClampedArray(900 * 700 * 4) }
  let state = 7
  for (let at = 0; at < pixels.data.length; at += 4) {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    pixels.data[at] = state & 0xff
    pixels.data[at + 1] = (state >> 8) & 0xff
    pixels.data[at + 2] = (state >> 16) & 0xff
    pixels.data[at + 3] = 255
  }
  const scan = await imagesToPdf([await encodeImage(pixels, { format: 'jpeg', quality: 95 })])
  assert.ok(scan.length > 300_000, `expected a big fixture, got ${scan.length}`)

  const fitted = await compressToFit(scan, 90_000)
  assert.ok(fitted.fits, 'it should have got under the limit')
  assert.ok(fitted.after <= 90_000, `${fitted.after} is over the limit`)

  // A gentler limit should stop earlier on the ladder, so it keeps more detail.
  const gentle = await compressToFit(scan, 250_000)
  assert.ok(gentle.fits)
  assert.ok(
    gentle.used.quality! > fitted.used.quality!,
    'a limit that is easy to meet should not reach for the harshest setting',
  )

  // Already small enough: handed straight back, byte for byte.
  const untouched = await compressToFit(scan, scan.length + 1)
  assert.ok(untouched.bytes === scan, 'the original, not a re-encode of it')
  assert.equal(untouched.replaced, 0)

  // A limit nothing can meet reports the closest it got rather than throwing,
  // because a file that is nearly small enough is still worth having.
  const impossible = await compressToFit(scan, 1000)
  assert.equal(impossible.fits, false)
  assert.ok(impossible.after < scan.length, 'it still shrank what it could')

  await assert.rejects(compressToFit(scan, 0), /1 or more/)
})

/**
 * A compressor that hands back a bigger file is worse than one that does
 * nothing, and it is the easy mistake to make: writing the document back out
 * costs a few bytes even when not one image changed.
 */
test('a PDF with nothing to compress comes back untouched, not larger', async () => {
  const doc = await PDFDocument.create()
  for (let page = 0; page < 4; page++) doc.addPage([300, 300])
  const source = await doc.save()

  const report = await compressPdf(source)
  assert.equal(report.images, 0)
  assert.equal(report.replaced, 0)
  assert.ok(report.after <= report.before, `${report.before} went in, ${report.after} came out`)
  assert.ok(Buffer.from(source).equals(report.bytes), 'the original bytes, byte for byte')
})
