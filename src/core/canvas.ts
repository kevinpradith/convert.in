/**
 * Drawing in a browser, and reading back what was drawn.
 *
 * A picture that only the browser can open, and every page of a PDF, gets its
 * pixels by way of a canvas. What comes back is not always what went on it:
 *
 * - A canvas has a largest size, and answers with blank pixels past it.
 * - Drawings give a computer away, so a browser that guards against tracking
 *   may change them on their way back. Brave, Safari and Firefox can alter the
 *   lowest bits. Firefox with `privacy.resistFingerprinting` hands out noise in
 *   place of the picture until the site is allowed to look.
 *
 * To the browser none of that is an error, so it is looked for here.
 */
import type { Pixels } from './images.ts'

/**
 * A canvas has a maximum area as well as a maximum side, both undocumented and
 * different per browser. Past it getImageData returns transparent black rather
 * than failing, so the size is checked before anything is drawn.
 *
 * The numbers are Chrome's, the tightest of the three engines: 65535 a side,
 * and 268435456 pixels of area.
 */
const MAX_SIDE = 65535
export const MAX_AREA = 268_435_456

export class CanvasTooSmall extends Error {}

export function checkSize(width: number, height: number): void {
  if (width < 1 || height < 1) throw new Error('the image has no pixels')
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_AREA) {
    throw new CanvasTooSmall(
      `this image is ${width}x${height}, which is larger than a browser canvas can hold`,
    )
  }
}

/** "Extract canvas data" is what Firefox calls it, in the list by the address. */
export class CanvasHidden extends Error {
  constructor() {
    super(
      'this browser hides what a page draws, which guards against tracking, so no picture ' +
        'can be made here. Allow this site to extract canvas data (Firefox has an icon for ' +
        'that beside the address) and try again, or use another browser',
    )
  }
}

/**
 * How far a channel can be off, out of 255, before anybody could see it. The
 * guards that only alter the lowest bits stay below it, and so do two decoders
 * that round differently.
 */
export const SLIGHT = 4

/** A card where every pixel has a colour of its own. */
const CARD = 16
const COLOURS = Array.from({ length: CARD * CARD }, (_, at) => [at, 255 - at, at ^ 85, 255])

/** Only the good answer is kept. A site can be allowed to look at any moment. */
let exact = false

/** The most that any channel of the card changes between drawing and reading. */
function change(): number {
  if (exact) return 0
  const context = blank(CARD, CARD)
  for (const [at, [red, green, blue]] of COLOURS.entries()) {
    context.fillStyle = `rgb(${red}, ${green}, ${blue})`
    context.fillRect(at % CARD, Math.floor(at / CARD), 1, 1)
  }
  const { data } = context.getImageData(0, 0, CARD, CARD)
  const most = COLOURS.flat().reduce(
    (sofar, channel, at) => Math.max(sofar, Math.abs(channel - data[at]!)),
    0,
  )
  exact = most === 0
  return most
}

/** Whether every bit that goes on a canvas comes back. */
export function canvasIsExact(): boolean {
  return change() === 0
}

/** To be asked before anything is made out of what a canvas says. */
function checkReadable(): void {
  if (change() > SLIGHT) throw new CanvasHidden()
}

function blank(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  // It is about to be read back out, so there is no point in the browser
  // keeping a GPU copy of it.
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) throw new Error('this browser would not give out a 2D canvas')
  return context
}

export function pixelsFrom(source: CanvasImageSource, width: number, height: number): Pixels {
  checkSize(width, height)
  checkReadable()
  const context = blank(width, height)
  context.drawImage(source, 0, 0)
  return context.getImageData(0, 0, width, height)
}

export async function canvasToBytes(
  ...drawing: Parameters<typeof canvasToBlob>
): Promise<Uint8Array> {
  return new Uint8Array(await (await canvasToBlob(...drawing)).arrayBuffer())
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  checkReadable()
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('canvas could not be encoded'))),
      type,
      quality,
    )
  })
}
