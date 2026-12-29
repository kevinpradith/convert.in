import { useState } from 'react'
import { decodeImage } from '../../core/images-browser.ts'
import {
  IMAGE_FORMATS,
  defaultQuality,
  encodeImage,
  extensionFor,
  hasLosslessOption,
  keepsAlpha,
  mimeType,
  resize,
  resizedTo,
  type ImageFormat,
} from '../../core/images.ts'
import { dotted } from '../../core/text.ts'
import { humanSize, sizeChange } from '../../core/units.ts'
import { Actions, BatchWorkspace, useBatch, useForgetOnChange } from '../batch.tsx'
import { PageGrid, SelectAll, useSelection } from '../PageGrid.tsx'
import { Field, Select, Slider, TextInput, Toggle } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { message, PICTURES, stem, toBlob } from '../files.ts'

export function Convert() {
  const t = useT()
  const batch = useBatch()
  const selection = useSelection(batch.items)
  const { chosen } = selection
  const [format, setFormat] = useState<ImageFormat>('webp')
  const [quality, setQuality] = useState(defaultQuality('webp'))
  const [touchedQuality, setTouchedQuality] = useState(false)
  const [lossless, setLossless] = useState(false)
  // Empty means "leave it alone", which is why these are strings rather than
  // numbers: a cleared box is a state a number cannot hold.
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')
  useForgetOnChange(batch, [format, quality, lossless, width, height])

  /**
   * Changing the target format moves the quality with it unless the slider has
   * been touched. The scales are not the same between formats, so carrying 82
   * from WebP over to AVIF would quietly ask for a much larger file.
   */
  function chooseFormat(next: ImageFormat) {
    setFormat(next)
    if (!touchedQuality) setQuality(defaultQuality(next))
    // The switch is hidden for a format with no choice, so leaving it on would
    // strand it: PNG to AVIF lossless, then to JPEG, and the encoder refuses a
    // setting there is no longer any control for.
    if (!hasLosslessOption(next)) setLossless(false)
  }

  /**
   * The caps as the core wants them, or nothing when both boxes are empty.
   * Built once per run so a bad number is reported before any work starts.
   */
  function sizing(): { width?: number; height?: number } | undefined {
    const wanted = {
      ...(width.trim() === '' ? {} : { width: Number(width) }),
      ...(height.trim() === '' ? {} : { height: Number(height) }),
    }
    if (wanted.width === undefined && wanted.height === undefined) return undefined
    // Throws on anything out of range, which run() turns into the error bar.
    resizedTo({ width: 100, height: 100, data: new Uint8ClampedArray(0) }, wanted)
    return wanted
  }

  async function run() {
    let wanted: ReturnType<typeof sizing>
    try {
      wanted = sizing()
    } catch (failure) {
      batch.setError(message(failure))
      return
    }
    await batch.run(
      async (item) => {
        const decoded = await decodeImage(item.bytes)
        const pixels = wanted === undefined ? decoded : resize(decoded, wanted)
        const bytes = await encodeImage(pixels, { format, quality, lossless })
        return {
          result: {
            blob: toBlob(bytes, mimeType(format)),
            name: `${stem(item.name)}.${extensionFor(format)}`,
            size: bytes.length,
          },
        }
      },
      t.progress(1, 1),
      chosen,
    )
  }

  const tiles = batch.items.map(({ id, url, name, bytes, result }) => ({
    id,
    url,
    caption: result
      ? dotted(
          result.name,
          humanSize(result.size),
          t.convert.change(sizeChange(bytes.length, result.size)),
        )
      : dotted(name, humanSize(bytes.length)),
  }))

  // JPEG is the one target with nowhere to keep transparency, so it is the one
  // that has to say what happens to it.
  const flattens = !keepsAlpha(format)

  return (
    <BatchWorkspace
      tool="convert"
      batch={batch}
      accept={PICTURES}
      add={t.pictures.add}
      count={t.pictures.count(batch.items.length)}
      controls={<SelectAll selection={selection} />}
      footer={
        <>
          <Field label={t.convert.format}>
            <Select
              value={format}
              onChange={chooseFormat}
              options={IMAGE_FORMATS.map((one) => ({ value: one, label: one.toUpperCase() }))}
            />
          </Field>

          {format !== 'png' && (
            <Field label={t.convert.quality}>
              {lossless ? (
                <span className="text-muted text-body">{t.convert.losslessNote}</span>
              ) : (
                <Slider
                  value={quality}
                  onChange={(next) => {
                    setTouchedQuality(true)
                    setQuality(next)
                  }}
                />
              )}
            </Field>
          )}

          {hasLosslessOption(format) && (
            <Toggle label={t.convert.lossless} checked={lossless} onChange={setLossless} />
          )}

          <Field label={t.convert.resize}>
            <TextInput
              type="number"
              min="1"
              aria-label={t.convert.width}
              placeholder={t.convert.width}
              value={width}
              onChange={setWidth}
              className="w-[74px]"
            />
            <span className="text-muted text-caption">×</span>
            <TextInput
              type="number"
              min="1"
              aria-label={t.convert.height}
              placeholder={t.convert.height}
              value={height}
              onChange={setHeight}
              className="w-[74px]"
            />
          </Field>

          <Actions
            batch={batch}
            label={t.convert.run(chosen.length, format.toUpperCase())}
            onRun={run}
          >
            {width.trim() !== '' && height.trim() !== '' && (
              <span className="text-muted text-caption">{t.convert.fits}</span>
            )}
            {flattens && <span className="text-muted text-caption">{t.convert.flattens}</span>}
          </Actions>
        </>
      }
    >
      <PageGrid tiles={tiles} selection={selection} onRemove={batch.remove} />
    </BatchWorkspace>
  )
}
