import { PDFName, PDFStream, type PDFDocument, type PDFImage } from '@cantoo/pdf-lib'
import { channelsOf, matters, toSrgb } from './colour.ts'
import { readProfile } from './image-meta.ts'
import { decodeWithCodec, encodeImage, sniff } from './images.ts'

/** The two colour spaces pdf-lib gives a picture that a profile can take the place of. */
const CHANNELS: Record<string, number> = { '/DeviceGray': 1, '/DeviceRGB': 3 }

/**
 * Put a JPEG or a PNG into a document the way it is, colours included.
 *
 * pdf-lib copies the numbers and calls them plain RGB, so a photo saved in
 * stronger colours than those would be paler on the page than it is anywhere
 * else. Its profile goes in as the colour space of the picture instead, which
 * costs a few hundred bytes and leaves every pixel alone.
 */
export async function embedPicture(pdf: PDFDocument, bytes: Uint8Array): Promise<PDFImage> {
  const format = sniff(bytes) === 'jpeg' ? 'jpeg' : 'png'
  const embed = (picture: Uint8Array) =>
    format === 'jpeg' ? pdf.embedJpg(picture) : pdf.embedPng(picture)

  const profile = await readProfile(bytes, format)
  if (profile === null || !matters(profile)) return embed(bytes)

  const channels = channelsOf(profile)
  if (format === 'png' && channels === 1) {
    // pdf-lib spreads the greys of a PNG over three channels, which a profile
    // for one cannot describe. PNG loses nothing by being written once more.
    const greys = toSrgb(await decodeWithCodec(bytes, format), profile)
    return embed(await encodeImage(greys, { format }))
  }

  const image = await embed(bytes)
  await image.embed()
  const { dict } = pdf.context.lookup(image.ref, PDFStream)
  if (channels !== null && channels === CHANNELS[String(dict.get(PDFName.of('ColorSpace')))]) {
    const space = pdf.context.register(pdf.context.flateStream(profile, { N: channels }))
    dict.set(PDFName.of('ColorSpace'), pdf.context.obj([PDFName.of('ICCBased'), space]))
  }
  return image
}
