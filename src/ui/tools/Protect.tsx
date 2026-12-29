import { useState } from 'react'
import {
  caveat,
  describeSecurity,
  protectPdf,
  unlockPdf,
  type ChangesLevel,
  type PrintingLevel,
  type Security,
} from '../../core/pdf-security.ts'
import {
  BatchWorkspace,
  Download,
  FileList,
  pdfOf,
  useBatch,
  useForgetOnChange,
  type Item,
} from '../batch.tsx'
import { Button, Field, Notice, Segmented, Select, TextInput, Toggle } from '../kit.tsx'
import { useT } from '../i18n.ts'

export function Protect() {
  const t = useT()
  const batch = useBatch()
  /** What each loaded file already carries, read once as it arrives. */
  const [locks, setLocks] = useState<Record<string, Security>>({})
  const [openPassword, setOpenPassword] = useState('')
  const [permissionsPassword, setPermissionsPassword] = useState('')
  const [password, setPassword] = useState('')
  const [printing, setPrinting] = useState<PrintingLevel>('high')
  const [changes, setChanges] = useState<ChangesLevel>('any')
  const [copying, setCopying] = useState(true)
  useForgetOnChange(batch, [printing, changes, copying])

  /**
   * Passwords are settings too, but only while they are typed. A finished run
   * empties the fields, and that must not take its own files along.
   */
  function typed(change: (password: string) => void) {
    return (password: string) => {
      change(password)
      batch.forget()
    }
  }

  /** Passwords live only in this component's state; nothing is ever persisted. */
  function forgetSecrets() {
    setOpenPassword('')
    setPermissionsPassword('')
    setPassword('')
  }

  function clear() {
    batch.clear()
    setLocks({})
    forgetSecrets()
  }

  async function open(files: File[]) {
    const added = await batch.add(files)
    const found: Record<string, Security> = {}
    for (const item of added) {
      try {
        found[item.id] = await describeSecurity(item.bytes)
      } catch {
        // A file that cannot even be inspected is left unmarked; the run itself
        // will say what is wrong with it in words.
      }
    }
    setLocks((previous) => ({ ...previous, ...found }))
  }

  async function run(work: (item: Item) => Promise<Uint8Array>, what: string) {
    const finished = await batch.run(
      async (item) => ({ result: pdfOf(item, what, await work(item)) }),
      t.working,
    )
    // The bytes are made by now, so the secrets that made them can go. After a
    // run that was stopped the fields hold what was typed since.
    if (finished) forgetSecrets()
  }

  const needsPassword = batch.items.filter((item) => locks[item.id]?.needsPassword === true)
  const locked = needsPassword.length === batch.items.length
  // Locking and unlocking are opposite operations, and a pile holding both
  // cannot be one button.
  const mixed = needsPassword.length > 0 && needsPassword.length < batch.items.length
  const anyRestricted = batch.items.some((item) => locks[item.id]?.encrypted === true)
  // A file that announces a password and then leaves its pages readable is the
  // one thing here nobody would think to check, and it changes what the file is
  // safe for. Named, because in a pile of twenty it has to be findable.
  const partlyOpen = batch.items.filter((item) => (locks[item.id]?.inTheClear.length ?? 0) > 0)
  const limitation = caveat({ openPassword, printing, changes, copying })

  return (
    <BatchWorkspace
      tool="protect"
      batch={batch}
      onFiles={open}
      controls={<Download batch={batch} />}
      onClear={clear}
    >
      <div className="mx-auto flex max-w-[560px] flex-col gap-5 p-5 sm:p-8">
        <Notice>
          {mixed
            ? t.batch.mixedLocks
            : locked
              ? t.protect.lockedNotice
              : anyRestricted
                ? t.protect.restrictedNotice
                : t.protect.cipher}
        </Notice>

        {partlyOpen.length > 0 && (
          <p
            role="alert"
            className="text-body border-line rounded-card border px-3 py-2 leading-relaxed"
          >
            {t.protect.partlyOpen(partlyOpen.map((item) => item.name).join(', '))}
          </p>
        )}

        {!mixed && locked && (
          <>
            <Password
              label={t.protect.password}
              autoComplete="off"
              value={password}
              onChange={typed(setPassword)}
            />
            <Button
              variant="primary"
              className="self-start"
              disabled={batch.busy !== null || password === ''}
              onClick={() => void run((item) => unlockPdf(item.bytes, password), 'unlocked')}
            >
              {batch.busy ?? t.protect.unlock}
            </Button>
          </>
        )}

        {!mixed && !locked && (
          <>
            <Password
              label={t.protect.openPassword}
              value={openPassword}
              onChange={typed(setOpenPassword)}
            />
            <span className="text-caption text-muted -mt-3.5">{t.protect.openHint}</span>

            <Password
              label={t.protect.permissionsPassword}
              value={permissionsPassword}
              onChange={typed(setPermissionsPassword)}
            />
            <span className="text-caption text-muted -mt-3.5">{t.protect.permissionsHint}</span>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <Field label={t.protect.printing}>
                <Segmented
                  value={printing}
                  onChange={setPrinting}
                  options={[
                    { value: 'none', label: t.protect.printingNone },
                    { value: 'low', label: t.protect.printingLow },
                    { value: 'high', label: t.protect.printingHigh },
                  ]}
                />
              </Field>
              <Field label={t.protect.changes}>
                <Select
                  value={changes}
                  onChange={setChanges}
                  options={[
                    { value: 'none', label: t.protect.changesNone },
                    { value: 'assembly', label: t.protect.changesAssembly },
                    { value: 'forms', label: t.protect.changesForms },
                    { value: 'comments', label: t.protect.changesComments },
                    { value: 'any', label: t.protect.changesAny },
                  ]}
                />
              </Field>
            </div>

            <Toggle label={t.protect.copying} checked={copying} onChange={setCopying} />

            {/* What the settings above are actually worth, recomputed as they
                change. A fixed footnote would be read once and stop meaning
                anything; this sharpens the moment a restriction is switched on,
                which is the moment the difference matters. */}
            <p className="text-caption text-muted max-w-[52ch] leading-[1.5]">
              {limitation === 'opensToAnyone'
                ? t.protect.restrictionsOpenToAnyone
                : limitation === 'liftableByReader'
                  ? t.protect.restrictionsLiftable
                  : t.protect.restrictionsNote}
            </p>

            <Button
              variant="primary"
              className="self-start"
              disabled={batch.busy !== null || (openPassword === '' && permissionsPassword === '')}
              onClick={() =>
                void run(
                  (item) =>
                    protectPdf(item.bytes, {
                      openPassword: openPassword || undefined,
                      permissionsPassword: permissionsPassword || undefined,
                      printing,
                      changes,
                      copying,
                      // A file that is already encrypted has to be opened
                      // before it can be locked again, and one that opens
                      // without a prompt opens with an empty password.
                      currentPassword: locks[item.id]?.encrypted === true ? '' : undefined,
                    }),
                  'protected',
                )
              }
            >
              {batch.busy ?? t.protect.lock}
            </Button>
          </>
        )}

        <FileList batch={batch} className="" />
      </div>
    </BatchWorkspace>
  )
}

/** One box under one caption, so here the caption is a real <label>. */
function Password({
  label,
  value,
  onChange,
  autoComplete = 'new-password',
}: {
  label: string
  value: string
  onChange: (password: string) => void
  autoComplete?: 'off' | 'new-password'
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-caption text-muted font-medium tracking-wide uppercase">{label}</span>
      <TextInput type="password" autoComplete={autoComplete} value={value} onChange={onChange} />
    </label>
  )
}
