import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
} from '@cantoo/pdf-lib'
import encodeJpeg from '@jsquash/jpeg/encode.js'
import { channelsOf, matters, toSrgb } from '../src/core/colour.ts'
import { readProfile } from '../src/core/image-meta.ts'
import { decodeImage } from '../src/core/images-node.ts'
import {
  encodeImage,
  hasLosslessOption,
  type ImageFormat,
  type Pixels,
} from '../src/core/images.ts'
import { imagesToPdf } from '../src/core/images-to-pdf.ts'
import { signPdf } from '../src/core/pdf-sign.ts'
import { makePng, withChunk, withSegment } from './fixtures.ts'

/*
  The colours expected here are not worked out by the code under test. They are
  what LittleCMS 2.19 makes of the same numbers with the very profiles built
  below, eight bits a channel, relative colorimetric.
*/

/* ---------- profiles ---------- */

const text = (word: string) => Buffer.from(word, 'latin1')
const u16 = (value: number) => Buffer.from([value >> 8, value & 0xff])
const u32 = (value: number) => Buffer.concat([u16(value >>> 16), u16(value & 0xffff)])
const fixed = (value: number) => u32(Math.round(value * 65536) >>> 0)

const tag = (kind: string, ...body: Buffer[]) => Buffer.concat([text(kind), u32(0), ...body])
const xyz = (...axis: number[]) => tag('XYZ ', ...axis.map(fixed))
/** A curve written as one of the five formulas there are for it. */
const formula = (form: number, ...numbers: number[]) =>
  tag('para', u16(form), u16(0), ...numbers.map(fixed))
const power = (gamma: number) => tag('curv', u32(1), u16(Math.round(gamma * 256)))
const straight = tag('curv', u32(0))
/** The same curve written as points along it. */
const points = (count: number, light: (value: number) => number) =>
  tag(
    'curv',
    u32(count),
    ...Array.from({ length: count }, (_, at) => u16(Math.round(light(at / (count - 1)) * 65535))),
  )

function makeProfile(space: string, tags: Record<string, Buffer>): Uint8Array {
  const names = Object.keys(tags)
  const header = Buffer.alloc(128)
  text('mntr').copy(header, 12)
  text(space.padEnd(4)).copy(header, 16)
  text('XYZ ').copy(header, 20)
  text('acsp').copy(header, 36)
  header.writeUInt32BE(0x04200000, 8) // the version, 4.2
  Buffer.concat([0.9642, 1, 0.8249].map(fixed)).copy(header, 68)

  let at = 132 + 12 * names.length
  const list: Buffer[] = [u32(names.length)]
  const bodies: Buffer[] = []
  for (const name of names) {
    const body = tags[name]!
    list.push(text(name), u32(at), u32(body.length))
    // Every entry starts at a multiple of four.
    bodies.push(body, Buffer.alloc(-body.length & 3))
    at += body.length + (-body.length & 3)
  }
  header.writeUInt32BE(at, 0)
  return Buffer.concat([header, ...list, ...bodies])
}

/** The red, green and blue of a kind of screen, in CIE XYZ as seen against D50. */
type Primaries = [number[], number[], number[]]
const DISPLAY_P3: Primaries = [
  [0.51512, 0.2412, -0.00105],
  [0.29198, 0.69225, 0.04189],
  [0.1571, 0.06657, 0.78407],
]
const ADOBE_RGB: Primaries = [
  [0.60974, 0.31111, 0.01947],
  [0.20528, 0.62567, 0.06087],
  [0.14919, 0.06322, 0.74457],
]
const SRGB: Primaries = [
  [0.43607, 0.22249, 0.01392],
  [0.38515, 0.71687, 0.09708],
  [0.14307, 0.06061, 0.7141],
]

const forColours = ([red, green, blue]: Primaries, curve: Buffer) =>
  makeProfile('RGB', {
    rXYZ: xyz(...red),
    gXYZ: xyz(...green),
    bXYZ: xyz(...blue),
    rTRC: curve,
    gTRC: curve,
    bTRC: curve,
  })
const forGreys = (curve: Buffer) => makeProfile('GRAY', { kTRC: curve })

/** The curve of sRGB, which Display P3 has too: as a formula, and as points. */
const srgbFormula = formula(3, 2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045)
const srgbPoints = points(1024, (value) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
)

const P3 = forColours(DISPLAY_P3, srgbFormula)

/** The curve of a printed grey, which is a good deal lighter than sRGB takes it for. */
const dots = (value: number) => value ** 1.75

/* ---------- pictures ---------- */

type Colour = [number, number, number]

const COLOURS: Colour[] = [
  [230, 60, 50],
  [60, 200, 70],
  [40, 90, 220],
  [240, 180, 40],
  [128, 128, 128],
  [250, 250, 250],
  [20, 30, 25],
  [200, 40, 160],
  [6, 3, 9],
  [0, 0, 0],
]
const IN_P3: Colour[] = [
  [250, 31, 34],
  [0, 203, 40],
  [10, 91, 228],
  [251, 177, 0],
  [128, 128, 128],
  [250, 250, 250],
  [17, 30, 25],
  [218, 0, 164],
  [7, 3, 10],
  [0, 0, 0],
]

/*
  Two pictures are compared as a whole or colour by colour, and never handed to
  assert.equal. When they differ it lists every number of both and the way from
  one list to the other, which takes gigabytes even for a picture this small.
*/

/** A field of 16 by 16 pixels for each colour, wide enough for a codec that blurs. */
const FIELD = 16

function fields(colours: Colour[]): Pixels {
  const width = colours.length * FIELD
  const data = new Uint8ClampedArray(width * FIELD * 4)
  for (let at = 0; at < data.length; at += 4) {
    data.set([...colours[Math.floor(((at / 4) % width) / FIELD)]!, 255], at)
  }
  return { data, width, height: FIELD }
}

/** The colour in the middle of each field. */
function middles({ data, width }: Pixels): Colour[] {
  return Array.from({ length: width / FIELD }, (_, field) => {
    const at = ((FIELD / 2) * width + field * FIELD + FIELD / 2) * 4
    return [data[at]!, data[at + 1]!, data[at + 2]!]
  })
}

function assertClose(got: Colour[], want: Colour[], allowed: number, what: string): void {
  assert.equal(got.length, want.length, what)
  const off = got.map((colour, at) =>
    Math.max(...colour.map((value, channel) => Math.abs(value - want[at]![channel]!))),
  )
  assert.ok(Math.max(...off) <= allowed, `${what}: ${JSON.stringify(got)}`)
}

/** Put a profile into a picture, the way each kind of file has a place for it. */
const PUT: Record<
  Exclude<ImageFormat, 'jxl'>,
  (picture: Uint8Array, profile: Uint8Array) => Uint8Array
> = {
  png: (picture, profile) =>
    withChunk(picture, 'iCCP', Buffer.concat([text('any name\0\0'), deflateSync(profile)])),

  // In three pieces, and not in their order.
  jpeg: (picture, profile) => {
    const third = Math.ceil(profile.length / 3)
    return [2, 3, 1].reduce(
      (file, piece) =>
        withSegment(
          file,
          0xe2,
          Buffer.concat([
            text('ICC_PROFILE\0'),
            Buffer.from([piece, 3]),
            profile.subarray((piece - 1) * third, piece * third),
          ]),
        ),
      picture,
    )
  },

  // The short form of a WebP has no room for anything but the picture, so it
  // becomes the long one: a list of what is in it and the size, then the rest.
  webp: (picture, profile) => {
    const little = (value: number, bytes: number) =>
      Buffer.from(Array.from({ length: bytes }, (_, at) => (value >> (8 * at)) & 0xff))
    const chunk = (name: string, body: Uint8Array) =>
      Buffer.concat([text(name), little(body.length, 4), body, Buffer.alloc(body.length % 2)])
    const size = [little(COLOURS.length * FIELD - 1, 3), little(FIELD - 1, 3)]
    const body = Buffer.concat([
      text('WEBP'),
      chunk('VP8X', Buffer.concat([little(0x20, 4), ...size])),
      chunk('ODD ', text('odd')),
      chunk('ICCP', profile),
      picture.subarray(12),
    ])
    return Buffer.concat([text('RIFF'), little(body.length, 4), body])
  },

  // One more box in the list of properties. The three boxes around the list say
  // how long they are, and one says where in the file the pixels are.
  avif: (picture, profile) => {
    const file = Buffer.from(picture)
    const box = Buffer.concat([u32(profile.length + 12), text('colrprof'), profile])
    const add = (at: number) => file.writeUInt32BE(file.readUInt32BE(at) + box.length, at)
    const pixels = u32(file.indexOf('mdat') + 4)
    for (const name of ['meta', 'iprp', 'ipco']) add(file.indexOf(name) - 4)
    add(file.indexOf(pixels, file.indexOf('iloc')))
    const list = file.indexOf('ipco') - 4
    const end = list + file.readUInt32BE(list) - box.length
    return Buffer.concat([file.subarray(0, end), box, file.subarray(end)])
  },
}

const PLACES = Object.keys(PUT) as (keyof typeof PUT)[]

/* ---------- reading a profile ---------- */

test('a picture comes out in the colours LittleCMS gives it', () => {
  const written: [string, Uint8Array, Colour[]][] = [
    ['Display P3, the curve as a formula', P3, IN_P3],
    ['Display P3, the curve as points', forColours(DISPLAY_P3, srgbPoints), IN_P3],
    [
      'Adobe RGB',
      forColours(ADOBE_RGB, power(563 / 256)),
      [
        [255, 57, 46],
        [0, 201, 53],
        [0, 90, 225],
        [255, 181, 0],
        [129, 129, 129],
        [250, 250, 250],
        [5, 24, 18],
        [233, 35, 164],
        [1, 0, 2],
        [0, 0, 0],
      ],
    ],
    [
      'a plain power, as a formula',
      forColours(DISPLAY_P3, formula(0, 2.2)),
      [
        [251, 25, 28],
        [0, 205, 35],
        [0, 91, 229],
        [251, 178, 0],
        [129, 129, 129],
        [250, 250, 250],
        [8, 24, 18],
        [220, 0, 166],
        [1, 0, 2],
        [0, 0, 0],
      ],
    ],
    [
      'a power that starts late',
      forColours(DISPLAY_P3, formula(1, 2.2, 0.95, 0.05)),
      [
        [252, 45, 44],
        [0, 207, 53],
        [21, 100, 231],
        [252, 182, 0],
        [135, 135, 135],
        [250, 250, 250],
        [23, 37, 31],
        [222, 14, 171],
        [11, 7, 14],
        [5, 5, 5],
      ],
    ],
    [
      'a power on top of some light',
      forColours(DISPLAY_P3, formula(2, 2.2, 0.95, 0.03, 0.01)),
      [
        [248, 47, 47],
        [0, 204, 54],
        [30, 98, 227],
        [248, 179, 0],
        [133, 133, 133],
        [247, 247, 247],
        [33, 43, 38],
        [218, 25, 168],
        [28, 27, 29],
        [26, 26, 26],
      ],
    ],
    [
      'a power and a line, both on top of some light',
      forColours(DISPLAY_P3, formula(4, 2.2, 0.95, 0.03, 0.3, 0.1, 0.02, 0.01)),
      [
        [249, 55, 56],
        [0, 205, 61],
        [42, 102, 228],
        [249, 181, 0],
        [136, 136, 136],
        [248, 248, 248],
        [51, 51, 56],
        [220, 38, 169],
        [36, 31, 40],
        [25, 25, 25],
      ],
    ],
    [
      'no curve at all',
      forColours(SRGB, straight),
      [
        [244, 133, 122],
        [133, 229, 143],
        [110, 160, 239],
        [248, 219, 110],
        [188, 188, 188],
        [253, 253, 253],
        [79, 96, 88],
        [229, 110, 208],
        [42, 28, 53],
        [0, 0, 0],
      ],
    ],
  ]
  for (const [name, profile, want] of written) {
    assert.equal(channelsOf(profile), 3, name)
    assertClose(middles(toSrgb(fields(COLOURS), profile)), want, 1, name)
  }

  const grey = (values: number[]) => values.map((value): Colour => [value, value, value])
  const greys = grey([60, 200, 90, 180, 128, 250, 30, 40, 0, 255])
  for (const [name, profile, want] of [
    ['a power', forGreys(power(2.2)), [57, 201, 90, 181, 129, 250, 24, 35, 0, 255]],
    ['five points', forGreys(points(5, dots)), [81, 212, 116, 196, 149, 251, 57, 67, 0, 255]],
    ['many points', forGreys(points(256, dots)), [80, 211, 112, 195, 149, 251, 42, 56, 0, 255]],
  ] as const) {
    assert.equal(channelsOf(profile), 1, name)
    assertClose(middles(toSrgb(fields(greys), profile)), grey([...want]), 1, `greys, ${name}`)
  }
})

test('a profile that only spells out sRGB costs a picture nothing', () => {
  const pixels = fields(COLOURS)
  for (const curve of [srgbFormula, srgbPoints]) {
    const profile = forColours(SRGB, curve)
    assert.equal(matters(profile), false)
    assert.ok(toSrgb(pixels, profile) === pixels, 'the very same pixels, not a copy')
  }
  assert.equal(matters(P3), true)
})

test('how see-through a pixel is has nothing to do with its colour', () => {
  const pixels = fields(COLOURS)
  for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = at % 251
  const after = toSrgb(pixels, P3)
  assert.ok(after.data.every((value, at) => at % 4 !== 3 || value === at % 251))
  assertClose(middles(after), IN_P3, 1, 'and the colour is followed all the same')
})

test('a profile nobody can follow leaves the picture as it was', () => {
  const pixels = fields(COLOURS)
  const kept = (profile: Uint8Array, why: string) =>
    assert.ok(toSrgb(pixels, profile) === pixels, why)

  kept(makeProfile('CMYK', { A2B0: tag('mft2') }), 'inks')
  kept(makeProfile('RGB', { A2B0: tag('mft2') }), 'a table, as scanners have them')
  kept(forColours(DISPLAY_P3, formula(5, 2.4)), 'a formula that does not exist')
  kept(forColours(DISPLAY_P3, tag('what', u32(0))), 'a curve that is something else')
  kept(forColours(DISPLAY_P3, formula(3, 2.4, 1, -0.5, 1, 0.1)), 'the root of less than nothing')
  kept(forColours(DISPLAY_P3, formula(0, -1)), 'more light than there is')
  kept(new Uint8Array(0), 'nothing')
  kept(new Uint8Array(4096).fill(0xff), 'not a profile')
  for (let length = 0; length < P3.length; length++) {
    kept(P3.subarray(0, length), `the first ${length} of its ${P3.length} bytes`)
    assert.equal(channelsOf(P3.subarray(0, length)), null, 'which is no profile to hand on either')
  }

  // Whole by its own account, and with an entry that lies outside all the same.
  const astray = Buffer.from(P3)
  astray.writeUInt32BE(astray.length, 132 + 4)
  kept(astray, 'an entry past the end')
})

/* ---------- finding one ---------- */

test('the profile is found in every kind of file that has a place for one', async () => {
  // One of an odd length, which two of the four have to pad.
  const profile = Buffer.concat([P3, Buffer.from([1])])
  for (const format of PLACES) {
    const picture = await encodeImage(fields(COLOURS), { format })
    assert.equal(await readProfile(picture, format), null, `${format}, none`)
    const found = await readProfile(PUT[format](picture, profile), format)
    assert.deepEqual(Buffer.from(found!), profile, format)

    // A file that was cut short anywhere is a file without a profile, or with
    // the part that is left, and never one that cannot be looked at.
    const whole = PUT[format](picture, profile)
    for (let length = 0; length < whole.length; length += 7) {
      await readProfile(whole.subarray(0, length), format)
    }
  }
})

test('a profile that is not all there is none', async () => {
  const jpeg = await encodeImage(fields(COLOURS), { format: 'jpeg' })
  const piece = (at: number, of: number) =>
    Buffer.concat([text('ICC_PROFILE\0'), Buffer.from([at, of]), P3.subarray(0, 100)])
  assert.equal(await readProfile(withSegment(jpeg, 0xe2, piece(1, 2)), 'jpeg'), null)
  assert.equal(await readProfile(withSegment(jpeg, 0xe2, piece(0, 1)), 'jpeg'), null)

  const packed = deflateSync(P3)
  const png = (data: Uint8Array) =>
    readProfile(withChunk(makePng(4, 4), 'iCCP', Buffer.concat([text('a\0\0'), data])), 'png')
  assert.equal(await png(packed.subarray(0, 40)), null, 'cut off')
  assert.equal(await png(Buffer.alloc(40, 7)), null, 'not packed at all')
  assert.ok((await png(deflateSync(Buffer.alloc(5 * 1024 * 1024)))) === null, 'far too large')

  // A box of no length at all, which a careless walk would never get past.
  assert.equal(await readProfile(new Uint8Array(64), 'avif'), null)
})

/* ---------- using it ---------- */

test('a picture is opened in the colours it was saved in', async () => {
  for (const format of PLACES) {
    const lossless = hasLosslessOption(format)
    const plain = await encodeImage(fields(COLOURS), { format, quality: 100, lossless })
    const near = format === 'jpeg' ? 6 : 1
    assertClose(middles(await decodeImage(plain)), COLOURS, near, `${format} without a profile`)
    const opened = await decodeImage(PUT[format](plain, P3))
    assertClose(middles(opened), IN_P3, near, `${format} in Display P3`)
  }
})

/** What a document says about the colours of its one picture, and the picture. */
async function pictureIn(file: Uint8Array) {
  const { context } = await PDFDocument.load(file)
  const pictures = context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream &&
        String(object.dict.get(PDFName.of('Subtype'))) === '/Image',
    )
  assert.equal(pictures.length, 1, 'one picture in the document')
  const picture = pictures[0]!
  const space = picture.dict.lookup(PDFName.of('ColorSpace'))
  if (!(space instanceof PDFArray)) return { picture, space: String(space) }
  const profile = space.lookup(1, PDFRawStream)
  return {
    picture,
    space: String(space.get(0)),
    channels: profile.dict.lookup(PDFName.of('N'), PDFNumber).asNumber(),
    profile: Buffer.from(decodePDFRawStream(profile).decode()),
  }
}

test('a picture takes its profile along into a PDF, and is not touched for it', async () => {
  const plain = forColours(SRGB, srgbFormula)
  for (const format of ['jpeg', 'png'] as const) {
    const bare = await encodeImage(fields(COLOURS), { format })
    const before = await pictureIn(await imagesToPdf([bare]))
    assert.equal(before.space, '/DeviceRGB', format)

    const after = await pictureIn(await imagesToPdf([PUT[format](bare, P3)]))
    assert.equal(after.space, '/ICCBased', format)
    assert.equal(after.channels, 3)
    assert.deepEqual(after.profile, P3)
    const stored = Buffer.from(after.picture.getContents())
    const untouched = format === 'png' ? before.picture.getContents() : PUT.jpeg(bare, P3)
    assert.ok(stored.equals(untouched), `${format}, byte for byte`)

    const same = await pictureIn(await imagesToPdf([PUT[format](bare, plain)]))
    assert.equal(same.space, '/DeviceRGB', `${format}, whose profile says nothing new`)

    // Not followed here, and no reason to keep it from a reader that can.
    const table = makeProfile('RGB', { A2B0: tag('mft2') })
    const scanned = await pictureIn(await imagesToPdf([PUT[format](bare, table)]))
    assert.deepEqual(scanned.profile, table, `${format}, from a scanner`)
  }
})

test('the greys of a picture come out as light as they were meant to', async () => {
  const lighter = forGreys(points(256, dots))

  const grey = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(0x30) }
  const jpeg = new Uint8Array(await encodeJpeg(new ImageData(grey.data, 8, 8), { color_space: 1 }))
  const scan = await pictureIn(await imagesToPdf([PUT.jpeg(jpeg, lighter)]))
  assert.equal(scan.space, '/ICCBased')
  assert.equal(scan.channels, 1, 'one channel in the picture, and one in its profile')
  const odd = await pictureIn(await imagesToPdf([PUT.jpeg(jpeg, P3)]))
  assert.equal(odd.space, '/DeviceGray', 'three in the profile fit no picture of one')

  // pdf-lib writes the one channel of a grey PNG out as three.
  const png = await pictureIn(await imagesToPdf([PUT.png(makePng(8, 8, 1), lighter)]))
  assert.equal(png.space, '/DeviceRGB')
  assert.equal(decodePDFRawStream(png.picture).decode()[0], 66, 'what LittleCMS makes of 48')
})

test('a signature keeps its colours as well', async () => {
  const page = await PDFDocument.create()
  page.addPage([200, 100])
  const signature = PUT.png(await encodeImage(fields(COLOURS), { format: 'png' }), P3)
  const signed = await pictureIn(await signPdf(await page.save(), { signature }))
  assert.equal(signed.space, '/ICCBased')
})
