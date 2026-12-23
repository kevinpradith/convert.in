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

/**
 * A JPEG with an EXIF block holding an orientation tag. Written by hand rather
 * than with a library, so the test knows exactly what the bytes say.
 */
export function withOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  const tiff: number[] = []
  const put16 = (value: number) => tiff.push(value & 0xff, (value >> 8) & 0xff)
  const put32 = (value: number) =>
    tiff.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff)
  tiff.push(0x49, 0x49) // little-endian
  put16(42)
  put32(8) // the first directory starts straight after this header
  put16(1) // one entry
  put16(0x0112) // Orientation
  put16(3) // SHORT
  put32(1)
  put16(orientation)
  put16(0)
  put32(0) // no second directory
  return withSegment(jpeg, 0xe1, Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff])) // "Exif\0\0"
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
