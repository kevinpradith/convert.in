import { useRef, useState } from 'react'
import { message } from './files.ts'

/** What a piece of work is handed while it is going on. */
export interface Job {
  /** Aborted as soon as nobody waits for this any more. */
  signal: AbortSignal
  /**
   * How far along it is, for the button. Throws once nobody waits, so a loop
   * that tells where it is ends there as well.
   */
  say: (progress: string) => void
}

/**
 * One piece of work at a time, and only for as long as somebody waits for it.
 *
 * Between the click and the result a file can be taken away and a setting
 * moved, and what comes out then belongs to nothing on the screen. So work does
 * not change the screen by itself. It hands back what to change as a function,
 * and that is left uncalled when the work was stopped in the meantime.
 *
 * Starting a second one while the first is going on does nothing: two clicks
 * inside one frame both get here, because the button that disabled itself has
 * not been drawn again yet.
 */
export function useJob(fail: (reason: string) => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const going = useRef<AbortController | null>(null)

  function stop(): void {
    going.current?.abort()
    going.current = null
    setBusy(null)
  }

  /** Says whether the work came to its end, well or badly, or was stopped. */
  async function start(
    label: string,
    work: (job: Job) => Promise<(() => void) | void>,
  ): Promise<boolean> {
    if (going.current !== null) return false
    going.current = new AbortController()
    const { signal } = going.current
    setBusy(label)
    try {
      const show = await work({
        signal,
        say: (progress) => {
          signal.throwIfAborted()
          setBusy(progress)
        },
      })
      if (signal.aborted) return false
      show?.()
    } catch (failure) {
      if (signal.aborted) return false
      fail(message(failure))
    }
    stop()
    return true
  }

  return { busy, start, stop }
}
