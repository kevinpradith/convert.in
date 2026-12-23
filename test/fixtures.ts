/** What more than one test file builds, in code, so the repo carries no binary blobs. */
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib'

export function pngChunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(typed))
  return Buffer.concat([length, typed, checksum])
}

/** Minimal grey PNG of the given size, stored as colours unless `channels` says 1. */
export function makePng(width: number, height: number, channels: 1 | 3 = 3): Uint8Array {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = channels === 3 ? 2 : 0 // colour type: truecolour, or greyscale
  const stride = 1 + width * channels
  const raw = Buffer.alloc(height * stride, 0x30)
  for (let y = 0; y < height; y++) raw[y * stride] = 0 // per-row filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** The same PNG with one more chunk, straight after the signature and the 25-byte IHDR. */
export function withChunk(png: Uint8Array, type: string, data: Uint8Array): Uint8Array {
  return Buffer.concat([png.subarray(0, 33), pngChunk(type, data), png.subarray(33)])
}

/** The same JPEG with one more segment, straight after the two bytes it starts with. */
export function withSegment(jpeg: Uint8Array, marker: number, data: Uint8Array): Uint8Array {
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), head, data, jpeg.subarray(2)])
}

/** A number in so many bytes, the smallest of them first. */
const little = (value: number, bytes: number) =>
  Buffer.from(Array.from({ length: bytes }, (_, at) => (value >> (8 * at)) & 0xff))

/**
 * A JPEG with an EXIF block holding an orientation tag. Written by hand rather
 * than with a library, so the test knows exactly what the bytes say. The block
 * starts with the order its numbers are in: II for the smallest byte first.
 */
export function withOrientation(
  jpeg: Uint8Array,
  orientation: number,
  order: 'II' | 'MM' = 'II',
): Uint8Array {
  const put = (value: number, bytes: number) =>
    order === 'II' ? little(value, bytes) : little(value, bytes).reverse()
  const tiff = Buffer.concat([
    Buffer.from(`Exif\0\0${order}`, 'latin1'),
    put(42, 2),
    put(8, 4), // the first directory starts straight after this header
    put(1, 2), // one entry
    put(0x0112, 2), // Orientation
    put(3, 2), // SHORT
    put(1, 4),
    put(orientation, 2),
    put(0, 2),
    put(0, 4), // no second directory
  ])
  return withSegment(jpeg, 0xe1, tiff)
}

export function webpChunk(name: string, body: Uint8Array): Buffer {
  const named = Buffer.concat([Buffer.from(name, 'latin1'), little(body.length, 4)])
  return Buffer.concat([named, body, Buffer.alloc(body.length % 2)])
}

/** The long form of a WebP: marks for what is in it and its size, then the chunks. */
export function longWebp(
  marks: number,
  width: number,
  height: number,
  ...chunks: Uint8Array[]
): Uint8Array {
  const size = [little(width - 1, 3), little(height - 1, 3)]
  const start = webpChunk('VP8X', Buffer.concat([little(marks, 4), ...size]))
  return webpChunk('RIFF', Buffer.concat([Buffer.from('WEBP', 'latin1'), start, ...chunks]))
}

/** One frame of an animated WebP: a still one of that size, with a place given to it. */
export function webpFrame(
  still: Uint8Array,
  [width, height]: [number, number],
  [x, y]: [number, number] = [0, 0],
): Buffer {
  const place = [x / 2, y / 2, width - 1, height - 1, 100].map((value) => little(value, 3))
  // What the long form of the still one starts with has no business in here.
  const chunks = still.subarray(still[15] === 0x58 ? 30 : 12)
  return webpChunk('ANMF', Buffer.concat([...place, Buffer.alloc(1), chunks]))
}

/** The picture in a document that holds one, as the document describes and stores it. */
export async function onlyPicture(file: Uint8Array): Promise<PDFRawStream> {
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
  return pictures[0]!
}
