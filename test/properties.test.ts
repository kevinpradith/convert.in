/**
 * Properties: what has to hold for every input, checked against inputs nobody
 * picked.
 *
 * core.test.ts says what a function answers for the cases somebody thought of.
 * This file says what must never happen whatever it is given: a page that is
 * not in the document, a file name that is a path, a control character on a
 * terminal, a parser that throws at a file it did not write. fast-check makes
 * up the inputs, and shrinks one that breaks a rule to the smallest that does.
 *
 * A failure prints its seed and path. Passing both to fc.assert replays it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'

import { firstFrame, readImageMeta } from '../src/core/image-meta.ts'
import { looksTruncated, resizedTo, sniff } from '../src/core/images.ts'
import { chunkPages, parseRanges, resolvePages } from '../src/core/pdf-pages.ts'
import { humanSize, sizeChange } from '../src/core/units.ts'
import { cap, oneLine, tame } from '../src/term.ts'
import { safeName } from '../src/ui/files.ts'
import { longWebp } from './fixtures.ts'

/** Any text at all, control characters and characters outside the first plane included. */
const anyText = fc.string({ unit: 'binary', maxLength: 400 })

/** The same, but as long as it may be. Left alone, fast-check prefers short ones. */
const longText = fc.string({ unit: 'binary', maxLength: 400, size: 'max' })

/** What is left of a character that was cut in two. */
const HALF_A_CHARACTER = /\p{Surrogate}/u

/** Text made of what a page range is made of, so that much of it is one. */
const rangeLikeText = fc.string({
  unit: fc.constantFrom(...'0123456789-, ', 'odd', 'even', '99999999999999999999'),
  maxLength: 12,
})

/** Bytes that start the way real files start, followed by anything. */
const fileLikeBytes = fc
  .tuple(
    fc.constantFrom<number[]>(
      [],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // PNG
      [0xff, 0xd8, 0xff, 0xe0], // JPEG with a JFIF segment
      [0xff, 0xd8, 0xff, 0xe1], // JPEG with an EXIF segment
      [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], // WebP
      [...longWebp(0x02, 9, 9), 0x41, 0x4e, 0x4d, 0x46], // WebP that moves, up to its first frame
      [0x42, 0x4d], // BMP
      [0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], // AVIF
      [0x3c, 0x3f, 0x78, 0x6d, 0x6c], // XML, so perhaps SVG
    ),
    fc.uint8Array({ maxLength: 300 }),
  )
  .map(([start, rest]) => Uint8Array.from([...start, ...rest]))

const pageTotal = fc.integer({ min: 1, max: 400 })

/* ---------- pages ---------- */

test('a page range only ever names pages the document has', () => {
  fc.assert(
    fc.property(fc.oneof(rangeLikeText, anyText), pageTotal, (spec, total) => {
      let pages: number[]
      try {
        pages = parseRanges(spec, total)
      } catch (error) {
        // Refusing is fine. What it says has to be about the range, though, and
        // not the inside of the parser.
        assert.match((error as Error).message, /page range/)
        return
      }
      assert.ok(pages.length > 0)
      // resolvePages is the check every operation runs, and it throws at a page
      // that is not there.
      assert.deepEqual(resolvePages(total, pages), pages)
    }),
  )
})

test('pages written out as a range are read back as the same pages', () => {
  const documentWithPages = pageTotal.chain((total) =>
    fc.record({
      total: fc.constant(total),
      pages: fc.array(fc.nat({ max: total - 1 }), { minLength: 1, maxLength: 40 }),
    }),
  )
  fc.assert(
    fc.property(documentWithPages, ({ total, pages }) => {
      const spec = pages.map((page) => page + 1).join(',')
      assert.deepEqual(parseRanges(spec, total), pages)
    }),
  )
})

test('splitting into chunks loses no page and repeats none', () => {
  fc.assert(
    fc.property(pageTotal, fc.integer({ min: 1, max: 500 }), (total, size) => {
      const chunks = chunkPages(total, size)
      assert.deepEqual(chunks.flat(), resolvePages(total))
      assert.ok(chunks.every((chunk) => chunk.length >= 1 && chunk.length <= size))
      // Only the last one may be short.
      assert.ok(chunks.slice(0, -1).every((chunk) => chunk.length === size))
    }),
  )
})

/* ---------- names and text out of somebody else's file ---------- */

test('a saved file name is never a path, hidden, reserved or too long', () => {
  const traps = fc.constantFrom('../', '..\\', '/', 'C:', 'NUL', 'com1', '.', ' ', '\u202e', '\0')
  const name = fc
    .array(fc.oneof(traps, anyText, longText, fc.constant('.pdf')), { maxLength: 8 })
    .map((parts) => parts.join(''))
  fc.assert(
    fc.property(name, (given) => {
      const safe = safeName(given)
      assert.ok(safe.length >= 1 && safe.length <= 200)
      assert.doesNotMatch(safe, /[/\\<>:"|?*]/, 'separators and what Windows refuses')
      assert.doesNotMatch(safe, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/)
      assert.doesNotMatch(safe, /^\.|^\s|[\s.]$/, 'hidden, or a name Windows would change')
      assert.doesNotMatch(safe, /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i)
      assert.doesNotMatch(safe, HALF_A_CHARACTER)
    }),
  )
})

test('a value out of a document cannot give the terminal an instruction', () => {
  fc.assert(
    fc.property(fc.oneof(anyText, longText), fc.integer({ min: 1, max: 200 }), (text, limit) => {
      const shown = cap(oneLine(tame(text)), limit)
      assert.ok(shown.length <= limit)
      assert.doesNotMatch(shown, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/)
      assert.doesNotMatch(shown, HALF_A_CHARACTER)
    }),
  )
})

/* ---------- images ---------- */

test('reading what a file says about itself never throws', () => {
  fc.assert(
    fc.property(fileLikeBytes, (bytes) => {
      const { orientation, dpi } = readImageMeta(bytes)
      assert.ok(Number.isInteger(orientation) && orientation >= 1 && orientation <= 8)
      assert.ok(dpi === null || (Number.isFinite(dpi) && dpi > 0))
      // Both are asked about every file anyone drops on the page.
      sniff(bytes)
      looksTruncated(bytes)
      firstFrame(bytes)
    }),
    { numRuns: 1000 },
  )
})

test('an image fitted into a box stays inside it and keeps a side', () => {
  const side = fc.integer({ min: 1, max: 8000 })
  fc.assert(
    fc.property(side, side, side, side, (width, height, boxWidth, boxHeight) => {
      const size = resizedTo(
        { width, height, data: new Uint8ClampedArray() },
        {
          width: boxWidth,
          height: boxHeight,
        },
      )
      assert.ok(size.width >= 1 && size.width <= boxWidth)
      assert.ok(size.height >= 1 && size.height <= boxHeight)
      // One of the two sides fills the box, or the image was shrunk for nothing.
      assert.ok(size.width === boxWidth || size.height === boxHeight)
    }),
  )
})

/* ---------- numbers ---------- */

test('a size is written the way it is compared: more bytes never read as fewer', () => {
  const inBytes = (size: string): number => {
    const [amount, unit] = size.split(' ')
    return Number(amount) * { B: 1, kB: 1e3, MB: 1e6 }[unit as 'B' | 'kB' | 'MB']
  }
  const bytes = fc.integer({ min: 0, max: 4_000_000_000 })
  fc.assert(
    fc.property(bytes, bytes, (one, other) => {
      const [smaller, larger] = one < other ? [one, other] : [other, one]
      assert.ok(inBytes(humanSize(smaller)) <= inBytes(humanSize(larger)))
      assert.ok(sizeChange(larger, smaller) >= 0, 'a smaller file is a saving, or no change')
    }),
  )
})
