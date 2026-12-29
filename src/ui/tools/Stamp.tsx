import { useState } from 'react'
import { numberPages, watermarkPdf, type Corner } from '../../core/pdf-stamp.ts'
import { Actions, BatchWorkspace, FileList, pdfOf, useBatch, useForgetOnChange } from '../batch.tsx'
import { PageGrid, useSelection } from '../PageGrid.tsx'
import { RangeSelect } from '../RangeSelect.tsx'
import { Field, Hint, Segmented, Select, TextInput, type Option } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { usePages } from '../pages.ts'

type Mode = 'watermark' | 'numbers'

/** Arrows, which need no translating, and the usual place first. */
const PLACES: Option<Corner>[] = [
  { value: 'bottom-center', label: '↓ ·' },
  { value: 'bottom-left', label: '↓ ←' },
  { value: 'bottom-right', label: '↓ →' },
  { value: 'top-center', label: '↑ ·' },
  { value: 'top-left', label: '↑ ←' },
  { value: 'top-right', label: '↑ →' },
]

export function Stamp() {
  const t = useT()
  const batch = useBatch()
  /**
   * Previews of the one document, so pages can be picked out. Empty once a
   * second file arrives: page 3 of one file is not page 3 of the next, and
   * rendering every page of a folder costs more than it tells anyone.
   */
  const { pages, busy: drawing } = usePages(batch.only, batch.setError)
  const selection = useSelection(pages)
  const chosen = selection.picked.map((page) => page.number)
  const [mode, setMode] = useState<Mode>('watermark')
  const [text, setText] = useState('DRAFT')
  const [opacity, setOpacity] = useState('0.12')
  const [angle, setAngle] = useState('45')
  const [position, setPosition] = useState<Corner>('bottom-center')
  const [start, setStart] = useState('1')
  const [format, setFormat] = useState('{n}')
  const [textSize, setTextSize] = useState('')
  const [margin, setMargin] = useState('28')

  const busy = drawing ?? batch.busy
  useForgetOnChange(batch, [
    mode,
    text,
    opacity,
    angle,
    position,
    start,
    format,
    textSize,
    margin,
    String(chosen),
  ])

  async function apply() {
    const common = {
      size: textSize.trim() === '' ? undefined : Number(textSize),
      // No selection means the whole document, which is what the core call
      // already understands as "pages omitted". Across several files there is
      // no selection to make, so every page of each is what gets stamped.
      pages: chosen.length === 0 ? undefined : chosen.map((number) => number - 1),
    }
    await batch.run(async (item) => {
      const pdf =
        mode === 'watermark'
          ? await watermarkPdf(item.bytes, {
              ...common,
              text,
              opacity: Number(opacity),
              angleDegrees: Number(angle),
            })
          : await numberPages(item.bytes, {
              ...common,
              position,
              start: Number(start),
              format,
              margin: Number(margin),
            })
      return { result: pdfOf(item, 'stamped', pdf) }
    }, t.working)
  }

  return (
    <BatchWorkspace
      tool="stamp"
      batch={batch}
      controls={
        <>
          {pages.length > 0 && <RangeSelect selection={selection} />}
          <Segmented
            aria-label={t.tools.stamp.label}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'watermark', label: t.stamp.watermark },
              { value: 'numbers', label: t.stamp.numbers },
            ]}
          />
        </>
      }
      busy={busy}
      footer={
        <>
          {mode === 'watermark' ? (
            <>
              <Field label={t.stamp.text}>
                <TextInput
                  value={text}
                  placeholder={t.stamp.textPlaceholder}
                  onChange={setText}
                  className="w-[150px]"
                />
              </Field>
              <Field label={t.stamp.opacity}>
                <TextInput
                  type="number"
                  min="0.02"
                  max="1"
                  step="0.02"
                  value={opacity}
                  onChange={setOpacity}
                  className="w-[78px]"
                />
              </Field>
              <Field label={t.stamp.angle}>
                <TextInput
                  type="number"
                  step="5"
                  value={angle}
                  onChange={setAngle}
                  className="w-[78px]"
                />
              </Field>
              <Field label={t.stamp.textSize}>
                <TextInput
                  type="number"
                  min="1"
                  placeholder={t.stamp.textSizeAuto}
                  value={textSize}
                  onChange={setTextSize}
                  className="w-[86px]"
                />
              </Field>
            </>
          ) : (
            <>
              <Field label={t.stamp.position}>
                <Select value={position} onChange={setPosition} options={PLACES} />
              </Field>
              <Field label={t.stamp.start}>
                <TextInput
                  type="number"
                  step="1"
                  value={start}
                  onChange={setStart}
                  className="w-[70px]"
                />
              </Field>
              <Field label={t.stamp.format}>
                <TextInput value={format} onChange={setFormat} className="w-[110px]" />
              </Field>
              <Field label={t.stamp.textSize}>
                <TextInput
                  type="number"
                  min="1"
                  placeholder="10"
                  value={textSize}
                  onChange={setTextSize}
                  className="w-[80px]"
                />
              </Field>
              <Field label={t.stamp.margin}>
                <TextInput
                  type="number"
                  min="0"
                  value={margin}
                  onChange={setMargin}
                  className="w-[80px]"
                />
              </Field>
            </>
          )}
          <Actions batch={batch} busy={busy} label={t.savePdf} onRun={apply} />
        </>
      }
    >
      <Hint>
        {pages.length === 0
          ? t.batch.everyPage
          : chosen.length === 0
            ? t.stamp.allPages
            : t.stamp.somePages(chosen.length)}
      </Hint>
      {pages.length > 0 ? (
        <PageGrid tiles={pages} selection={selection} />
      ) : (
        <FileList batch={batch} />
      )}
    </BatchWorkspace>
  )
}
