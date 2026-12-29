/**
 * What the numbers in a picture stand for.
 *
 * Not every picture is saved in the colours of the web. The red of a camera or
 * of a good screen is a stronger red, and a profile inside the file says so:
 * read without the profile, as every program reads a picture that carries none,
 * the same numbers are a paler photo. The codecs here hand out the numbers and
 * drop the profile, so the numbers are turned into sRGB on the way.
 *
 * Followed here are the profiles made of a curve for each channel and a matrix:
 * the kind that stands for a screen, or for a set of colours such as Display P3
 * and Adobe RGB. The ones made of a table belong to printers and some scanners,
 * and a picture with one of those keeps the numbers it came with.
 */
import type { Pixels } from './images.ts'

type Three<T> = readonly [T, T, T]

/** The same done to each of three, in a way that TypeScript still counts them. */
function each<T, U>([a, b, c]: Three<T>, change: (one: T) => U): Three<U> {
  return [change(a), change(b), change(c)]
}

/** What a profile makes of a picture's numbers, worked out once for every pixel. */
interface Reading {
  /** The light behind each of the 256 values, for red, green and blue. */
  light: Three<Float64Array>
  /** From that light to the light of sRGB, row by row. */
  matrix: Three<Three<number>>
}

/**
 * Every profile measures its colours against the same white, D50, in CIE XYZ.
 * This is the way from there to the red, green and blue of sRGB: the inverse of
 * the three colours in sRGB's own profile.
 */
const XYZ_TO_SRGB: Three<Three<number>> = [
  [3.1341122, -1.6173925, -0.4906334],
  [-0.9787873, 1.9162796, 0.0334547],
  [0.071983, -0.2289859, 1.4053851],
]

/** The sRGB value for each of 65536 even steps of light, made when first needed. */
let srgbValues: Uint8ClampedArray | undefined

function srgbValue(light: number): number {
  srgbValues ??= Uint8ClampedArray.from({ length: 65536 }, (_, step) => {
    const amount = step / 65535
    return 255 * (amount <= 0.0031308 ? amount * 12.92 : 1.055 * amount ** (1 / 2.4) - 0.055)
  })
  return srgbValues[Math.round(Math.min(1, Math.max(0, light)) * 65535)]!
}

/** A run of bytes out of a profile. One that is not all there throws, which {@link readingOf} expects. */
function part(profile: Uint8Array, at: number, length: number): DataView {
  if (at + length > profile.length) throw new Error('the profile stops early')
  return new DataView(profile.buffer, profile.byteOffset + at, length)
}

function word(view: DataView, at: number): string {
  return String.fromCharCode(...[0, 1, 2, 3].map((index) => view.getUint8(at + index)))
}

/** The entry a profile files under a four-letter name. */
function entry(profile: Uint8Array, name: string): DataView {
  const whole = part(profile, 0, profile.length)
  const entries = whole.getUint32(128)
  for (let index = 0; index < entries; index++) {
    const at = 132 + index * 12
    if (word(whole, at) === name) {
      return part(profile, whole.getUint32(at + 4), whole.getUint32(at + 8))
    }
  }
  throw new Error(`no ${name} in this profile`)
}

/** Fractions are kept as whole numbers of 1/65536. */
function fraction(view: DataView, at: number): number {
  return view.getInt32(at) / 65536
}

/** The curve from a value to the light it stands for, both from 0 to 1. */
function curve(view: DataView): (value: number) => number {
  const kind = word(view, 0)
  if (kind === 'curv') {
    const count = view.getUint32(8)
    if (count === 0) return (value) => value
    if (count === 1) {
      const gamma = view.getUint16(12) / 256
      return (value) => value ** gamma
    }
    const point = (index: number) => view.getUint16(12 + index * 2) / 65535
    return (value) => {
      const place = value * (count - 1)
      const below = Math.floor(place)
      const above = Math.min(below + 1, count - 1)
      return point(below) + (point(above) - point(below)) * (place - below)
    }
  }
  if (kind !== 'para') throw new Error(`a curve cannot be made of ${kind}`)
  const number = (index: number) => fraction(view, 12 + index * 4)
  const gamma = number(0)
  const power = (value: number) => (number(1) * value + number(2)) ** gamma
  switch (view.getUint16(8)) {
    case 0:
      return (value) => value ** gamma
    case 1:
      return (value) => (value >= -number(2) / number(1) ? power(value) : 0)
    case 2:
      return (value) => (value >= -number(2) / number(1) ? power(value) : 0) + number(3)
    case 3:
      return (value) => (value >= number(4) ? power(value) : number(3) * value)
    case 4:
      return (value) =>
        value >= number(4) ? power(value) + number(5) : number(3) * value + number(6)
    default:
      throw new Error('a kind of curve that did not exist when this was written')
  }
}

function lightOf(view: DataView): Float64Array {
  const amount = curve(view)
  const light = Float64Array.from({ length: 256 }, (_, value) => amount(value / 255))
  if (!light.every(Number.isFinite)) throw new Error('a curve that leads nowhere')
  return light
}

/**
 * How many channels a profile describes: one for greys, three for colours. Null
 * for inks, and for a profile that is not all there.
 */
export function channelsOf(profile: Uint8Array): 1 | 3 | null {
  if (profile.length < 132) return null
  const header = part(profile, 0, 132)
  if (header.getUint32(0) > profile.length) return null
  const space = word(header, 16)
  if (space === 'GRAY') return 1
  return space === 'RGB ' ? 3 : null
}

/** Take a profile apart. Null for the kinds not followed here, and for a damaged one. */
function readingOf(profile: Uint8Array): Reading | null {
  try {
    switch (channelsOf(profile)) {
      case null:
        return null
      case 1: {
        const grey = lightOf(entry(profile, 'kTRC'))
        return {
          light: [grey, grey, grey],
          matrix: [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ],
        }
      }
      case 3: {
        const primaries = each(['rXYZ', 'gXYZ', 'bXYZ'], (name) => {
          const view = entry(profile, name)
          return each([8, 12, 16], (at) => fraction(view, at))
        })
        return {
          light: each(['rTRC', 'gTRC', 'bTRC'], (name) => lightOf(entry(profile, name))),
          matrix: each(XYZ_TO_SRGB, ([a, b, c]) =>
            each(primaries, ([x, y, z]) => a * x + b * y + c * z),
          ),
        }
      }
    }
  } catch {
    return null
  }
}

function applied({ light: [red, green, blue], matrix }: Reading, pixels: Pixels): Pixels {
  const [[rr, rg, rb], [gr, gg, gb], [br, bg, bb]] = matrix
  const data = new Uint8ClampedArray(pixels.data)
  for (let at = 0; at < data.length; at += 4) {
    const r = red[data[at]!]!
    const g = green[data[at + 1]!]!
    const b = blue[data[at + 2]!]!
    data[at] = srgbValue(rr * r + rg * g + rb * b)
    data[at + 1] = srgbValue(gr * r + gg * g + gb * b)
    data[at + 2] = srgbValue(br * r + bg * g + bb * b)
  }
  return { data, width: pixels.width, height: pixels.height }
}

/** Eight steps of red, green and blue against each other, which is every kind of colour once. */
const SWATCH: Pixels = {
  data: Uint8ClampedArray.from({ length: 512 * 4 }, (_, at) => {
    const step = ((at >> 2) >> ((at & 3) * 3)) & 7
    return (at & 3) === 3 ? 255 : Math.round((step * 255) / 7)
  }),
  width: 512,
  height: 1,
}

/** Whether a reading leaves every colour where it was, give or take the last step of 256. */
function changesNothing(reading: Reading): boolean {
  const { data } = applied(reading, SWATCH)
  return data.every((value, at) => Math.abs(value - SWATCH.data[at]!) <= 1)
}

/**
 * Whether a picture looks different to somebody who is not given its profile.
 * Not when all the profile does is spell out sRGB, which is what a picture
 * without one is taken for.
 */
export function matters(profile: Uint8Array): boolean {
  const reading = readingOf(profile)
  return reading === null || !changesNothing(reading)
}

/**
 * The same picture with its colours said in sRGB. A colour stronger than any
 * sRGB has becomes the strongest one there is, as it does on a screen.
 */
export function toSrgb(pixels: Pixels, profile: Uint8Array): Pixels {
  const reading = readingOf(profile)
  return reading === null || changesNothing(reading) ? pixels : applied(reading, pixels)
}
