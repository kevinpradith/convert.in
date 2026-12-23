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
import { humanSize, sizeChange } from '../../core/units.ts'
import { useBatch } from '../batch.tsx'
import { FilePicker } from '../Dropzone.tsx'
import { PageGrid, type Tile } from '../PageGrid.tsx'
import { Spacer, Workspace } from '../Workspace.tsx'
import {
  Button,
  DownloadIcon,
  Field,
  PlusIcon,
  Select,
  Slider,
  SwapIcon,
  TextInput,
  Toggle,
} from '../kit.tsx'
import { useT } from '../i18n.ts'
import { message, stem, toBlob } from '../files.ts'

/**
 * Anything a browser can open. The list is what the file picker offers rather
 * than what is enforced: the file's own leading bytes decide that, since phones
 * hand out HEIC photos named .jpg.
 */
const ACCEPT = '.png,.jpg,.jpeg,.webp,.avif,.jxl,.gif,.bmp,.tif,.tiff,.ico,.heic,.heif,.svg'

export function Convert() {
  const t = useT()
  const batch = useBatch()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [format, setFormat] = useState<ImageFormat>('webp')
  const [quality, setQuality] = useState(defaultQuality('webp'))
  const [touchedQuality, setTouchedQuality] = useState(false)
  const [lossless, setLossless] = useState(false)
  // Empty means "leave it alone", which is why these are strings rather than
  // numbers: a cleared box is a state a number cannot hold.
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')

  // Asked of what is loaded rather than of the selection, which still names a
  // tile after it has been removed.
  const picked = batch.items.filter((item) => selected.has(item.id))
  const chosen = picked.length > 0 ? picked : batch.items
  const all = picked.length === batch.items.length

  function add(files: File[]) {
    void batch.add(files)
  }

  function clear() {
    batch.clear()
    setSelected(new Set())
  }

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
    batch.forget()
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

  const loaded = batch.items.length > 0
  const tiles: Tile[] = batch.items.map(({ id, url, name, bytes, result }) => ({
    id,
    url,
    caption: result
      ? `${result.name} · ${humanSize(result.size)} · ${t.convert.change(sizeChange(bytes.length, result.size))}`
      : `${name} · ${humanSize(bytes.length)}`,
  }))

  // JPEG is the one target with nowhere to keep transparency, so it is the one
  // that has to say what happens to it.
  const flattens = !keepsAlpha(format)

  return (
    <Workspace
      title={t.tools.convert.label}
      accept={ACCEPT}
      onFiles={add}
      error={batch.error}
      busy={batch.busy}
      empty={
        loaded
          ? undefined
          : { icon: <SwapIcon />, title: t.convert.emptyTitle, hint: t.convert.emptyHint }
      }
      toolbar={
        loaded ? (
          <>
            <FilePicker accept={ACCEPT} onFiles={add}>
              <Button>
                <PlusIcon />
                {t.convert.add}
              </Button>
            </FilePicker>
            <span className="text-muted text-body hidden truncate sm:inline">
              {t.convert.count(batch.items.length)}
            </span>
            <Spacer />
            <Button
              variant="ghost"
              onClick={() =>
                setSelected(all ? new Set() : new Set(batch.items.map((item) => item.id)))
              }
            >
              {all ? t.deselectAll : t.selectAll}
            </Button>
            <Button variant="ghost" onClick={clear}>
              {t.clear}
            </Button>
          </>
        ) : undefined
      }
      footer={
        loaded ? (
          <>
            <Field label={t.convert.format}>
              <Select
                aria-label={t.convert.format}
                value={format}
                onChange={(event) => chooseFormat(event.target.value as ImageFormat)}
              >
                {IMAGE_FORMATS.map((one) => (
                  <option key={one} value={one}>
                    {one.toUpperCase()}
                  </option>
                ))}
              </Select>
            </Field>

            {format !== 'png' && (
              <Field label={t.convert.quality}>
                {lossless ? (
                  <span className="text-muted text-body">{t.convert.losslessNote}</span>
                ) : (
                  <Slider
                    label={t.convert.quality}
                    value={quality}
                    onChange={(next) => {
                      setTouchedQuality(true)
                      setQuality(next)
                      batch.forget()
                    }}
                  />
                )}
              </Field>
            )}

            {hasLosslessOption(format) && (
              <Toggle
                label={t.convert.lossless}
                checked={lossless}
                onChange={(next) => {
                  setLossless(next)
                  batch.forget()
                }}
              />
            )}

            <Field label={t.convert.resize}>
              <TextInput
                type="number"
                min="1"
                aria-label={t.convert.width}
                placeholder={t.convert.width}
                value={width}
                onChange={(event) => {
                  setWidth(event.target.value)
                  batch.forget()
                }}
                className="w-[74px]"
              />
              <span className="text-muted text-caption">×</span>
              <TextInput
                type="number"
                min="1"
                aria-label={t.convert.height}
                placeholder={t.convert.height}
                value={height}
                onChange={(event) => {
                  setHeight(event.target.value)
                  batch.forget()
                }}
                className="w-[74px]"
              />
            </Field>

            <Spacer />
            {width.trim() !== '' && height.trim() !== '' && (
              <span className="text-muted text-caption">{t.convert.fits}</span>
            )}
            {flattens && <span className="text-muted text-caption">{t.convert.flattens}</span>}
            {batch.results.length > 0 && (
              <Button onClick={() => void batch.download()}>
                <DownloadIcon />
                {t.convert.download(batch.results.length)}
              </Button>
            )}
            <Button variant="primary" onClick={() => void run()} disabled={batch.busy !== null}>
              {batch.busy ?? t.convert.run(chosen.length, format.toUpperCase())}
            </Button>
          </>
        ) : undefined
      }
    >
      <PageGrid
        tiles={tiles}
        selected={selected}
        onToggle={(id) =>
          setSelected((previous) => {
            const next = new Set(previous)
            if (!next.delete(id)) next.add(id)
            return next
          })
        }
        onRemove={batch.remove}
      />
    </Workspace>
  )
}
