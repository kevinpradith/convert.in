import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import '../src/core/images-node.ts'
import { decodeWithCodec, encodeImage } from '../src/core/images.ts'
import { imagesToPdf } from '../src/core/images-to-pdf.ts'
import { fetchPart, PartMissing } from '../src/core/parts.ts'
import { compressPdf } from '../src/core/pdf-compress.ts'

/*
  A codec starts once and then stays, so this is a file of its own: Node runs
  each one in a process of its own, where nothing has been started yet. For the
  same reason the order matters here. Whoever is first to use a codec is the one
  who can see it fail to start.
*/

const pixels = { width: 40, height: 30, data: new Uint8ClampedArray(40 * 30 * 4).fill(200) }

/** Have something tried while one file cannot be fetched, and refused for that. */
async function without(t: TestContext, file: string, use: () => Promise<unknown>): Promise<void> {
  const upstream = globalThis.fetch
  const cut = t.mock.method(globalThis, 'fetch', (...args: Parameters<typeof fetch>) =>
    String(args[0]).includes(file)
      ? Promise.reject(new TypeError('Failed to fetch'))
      : upstream(...args),
  )
  await assert.rejects(use(), PartMissing, `without ${file}`)
  cut.mock.restore()
}

test('a codec that did not arrive is not blamed on the picture, and gets another try', async (t) => {
  for (const format of ['webp', 'avif', 'jxl'] as const) {
    const write = () => encodeImage(pixels, { format })
    await without(t, `${format}_enc`, write)
    const written = await write()
    const read = () => decodeWithCodec(written, format)
    await without(t, `${format}_dec`, read)
    assert.equal((await read()).width, 40, format)
  }

  // Two of them write a PNG, one after the other.
  const write = () => encodeImage(pixels, { format: 'png' })
  await without(t, 'squoosh_png', write)
  await without(t, 'squoosh_oxipng', write)
  assert.equal((await decodeWithCodec(await write(), 'png')).width, 40)
})

test('compressing says when it had nothing to read the pictures with', async (t) => {
  const write = () => encodeImage(pixels, { format: 'jpeg', quality: 95 })
  await without(t, 'mozjpeg_enc', write)
  const scan = await imagesToPdf([await write()])

  // Left to itself it reports a picture that it could not make any smaller,
  // which is what somebody is told whose file is small enough already.
  const compress = () => compressPdf(scan, { quality: 40 })
  await without(t, 'mozjpeg_dec', compress)
  assert.equal((await compress()).images, 1)
})

test('a codec that is running still says what is wrong with the picture', async () => {
  for (const format of ['jpeg', 'webp', 'avif', 'jxl', 'png'] as const) {
    await assert.rejects(decodeWithCodec(new Uint8Array(64), format), /could not be read/, format)
  }
})

test('a file that is answered with an error page has not arrived either', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('gone', { status: 404 }))
  await assert.rejects(fetchPart('/pdfjs/wasm/openjpeg.wasm'), PartMissing)
})
