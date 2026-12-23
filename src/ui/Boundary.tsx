import { Component, type ErrorInfo, type ReactNode } from 'react'
import { PartMissing } from '../core/parts.ts'
import { Button } from './kit.tsx'
import { STRINGS } from './i18n.ts'
import type { Lang } from './prefs.ts'

/**
 * A tool that throws while rendering takes the whole page down with it: React
 * unmounts the tree, the window goes white, and every document loaded into
 * every other tool is gone with it. Nothing here is recoverable from disk,
 * because nothing here was ever on disk.
 *
 * So each tool is wrapped separately. One failing tool leaves the others
 * holding their files, and the message says what to do rather than leaving a
 * blank rectangle. A tool that never arrived ends up here as well, and that has
 * nothing to do with any file, so it is told apart.
 *
 * This has to be a class: React exposes error catching only through
 * componentDidCatch and getDerivedStateFromError, and there is no hook for it.
 */
export class Boundary extends Component<
  { lang: Lang; onRetry: () => void; children: ReactNode },
  { failed?: 'broke' | 'lost' }
> {
  override state: { failed?: 'broke' | 'lost' } = {}

  static getDerivedStateFromError(error: unknown): { failed: 'broke' | 'lost' } {
    return { failed: error instanceof PartMissing ? 'lost' : 'broke' }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // Nothing is reported anywhere: this app has nowhere to report to, and
    // sending a stack trace from a document tool is exactly what it promises
    // not to do. The console is for whoever opens it.
    console.error('convert.in: a tool stopped working', error, info.componentStack)
  }

  override render(): ReactNode {
    const { failed } = this.state
    if (failed === undefined) return this.props.children
    const t = STRINGS[this.props.lang]
    return (
      <div className="flex h-full items-center justify-center p-6 sm:p-8">
        <div className="flex max-w-[46ch] flex-col items-center gap-4 text-center">
          <h2 className="text-title font-semibold">{t[failed].title}</h2>
          <p className="text-muted text-body leading-[1.55]">{t[failed].hint}</p>
          <Button
            variant="primary"
            onClick={() => {
              this.props.onRetry()
              this.setState({ failed: undefined })
            }}
          >
            {t.tryAgain}
          </Button>
        </div>
      </div>
    )
  }
}
