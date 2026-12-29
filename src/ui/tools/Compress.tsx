import { useState } from 'react'
import { compressPdf, compressToFit } from '../../core/pdf-compress.ts'
import { dotted } from '../../core/text.ts'
import { humanSize, sizeChange } from '../../core/units.ts'
import { Actions, BatchWorkspace, FileList, pdfOf, useBatch, useForgetOnChange } from '../batch.tsx'
import { Field, Hint, Select, Slider } from '../kit.tsx'
import { useT } from '../i18n.ts'

/** Caps offered rather than a free number: these are the sizes worth printing at. */
const LONGEST_SIDES = ['', '2400', '1600', '1200', '800']

/**
 * The limits upload forms actually ask for. A visa application wants 100 to
 * 500KB, an HR portal 2MB, a court filing 5MB; nobody is ever told to hit
 * 1.37MB, so a free number field would be a worse question than a list.
 */
const TARGETS = [0, 100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000]

export function Compress() {
  const t = useT()
  const batch = useBatch()
  const [quality, setQuality] = useState(55)
  const [maxSide, setMaxSide] = useState('')
  const [target, setTarget] = useState(0)
  useForgetOnChange(batch, [quality, maxSide, target])

  async function run() {
    await batch.run(async (item) => {
      // A file already under the limit is copied out rather than re-encoded:
      // meeting a limit it already meets would only cost it quality.
      if (target > 0 && item.bytes.length <= target) {
        return { note: t.compress.alreadyUnder(humanSize(target)) }
      }
      const settings = { quality, ...(maxSide === '' ? {} : { maxSide: Number(maxSide) }) }
      const result =
        target > 0
          ? await compressToFit(item.bytes, target, {})
          : { ...(await compressPdf(item.bytes, settings)), fits: true }
      // Why nothing happened, in the words that name the reason rather than
      // leaving a result of "0% smaller" to be read as a broken tool.
      if (result.replaced === 0) {
        return {
          note:
            result.images === 0 ? t.compress.nothingToDo : t.compress.noneSmaller(result.images),
        }
      }
      return {
        result: pdfOf(item, 'compressed', result.bytes),
        note: dotted(
          `${humanSize(result.before)} → ${humanSize(result.after)}`,
          t.compress.result(sizeChange(result.before, result.after), result.replaced),
          // A limit nothing could meet is worth saying: the file is still
          // offered, but sending it somewhere that will bounce it is worse
          // than being told now.
          !result.fits && t.compress.tooBig(humanSize(result.after), humanSize(target)),
        ),
      }
    }, t.compress.working)
  }

  return (
    <BatchWorkspace
      tool="compress"
      batch={batch}
      footer={
        <>
          <Field label={t.compress.target}>
            <Select
              value={String(target)}
              onChange={(size) => setTarget(Number(size))}
              options={TARGETS.map((size) => ({
                value: String(size),
                label: size === 0 ? t.compress.noTarget : humanSize(size),
              }))}
            />
          </Field>
          {/* A limit picks its own settings, so offering these as well would
              be two answers to one question. */}
          {target === 0 && (
            <>
              <Field label={t.compress.quality}>
                <Slider value={quality} onChange={setQuality} />
              </Field>
              <Field label={t.compress.maxSide}>
                <Select
                  value={maxSide}
                  onChange={setMaxSide}
                  options={LONGEST_SIDES.map((side) => ({
                    value: side,
                    label: side === '' ? t.compress.unlimited : `${side} px`,
                  }))}
                />
              </Field>
            </>
          )}
          <Actions batch={batch} label={t.compress.run} onRun={run} />
        </>
      }
    >
      <Hint>{target === 0 ? t.compress.hint : t.compress.targetHint}</Hint>
      <FileList batch={batch} />
    </BatchWorkspace>
  )
}
