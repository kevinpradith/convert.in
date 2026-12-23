import { createContext, type ReactNode } from 'react'
import { cx, Icon, type IconProps } from './kit.tsx'
import { STRINGS } from './i18n.ts'
import type { Lang } from './prefs.ts'

export const TOOL_IDS = [
  'convert',
  'compress',
  'images',
  'organize',
  'stamp',
  'sign',
  'protect',
  'clean',
  'redact',
  'export',
] as const
export type ToolId = (typeof TOOL_IDS)[number]

const MARKS: Record<ToolId, ReactNode> = {
  /** The converter's mark: one picture turning into another. */
  convert: (
    <>
      <rect x="1.5" y="3" width="8" height="7" rx="1.8" />
      <path d="M3 8.5 5 6.5l1.5 1.5" />
      <path d="M8 13h5.5M11.5 11 13.5 13l-2 2" />
    </>
  ),
  /** Compression: a page squeezed inwards from both sides. */
  compress: (
    <>
      <rect x="3" y="2" width="10" height="12" rx="2" />
      <path d="M5.5 6.5h5M8 4.5v2M8 9.5v2M5.5 9.5h5" />
    </>
  ),
  images: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="2.5" />
      <circle cx="5.75" cy="6.25" r="1" />
      <path d="M2.5 11 6 8l2.5 2 2-1.5L13.5 11" />
    </>
  ),
  organize: (
    <>
      <rect x="2" y="2.5" width="8" height="11" rx="2" />
      <path d="M12 4.5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2" />
    </>
  ),
  stamp: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5 11 11 5M5.5 5.5h.01M10.5 10.5h.01" />
    </>
  ),
  /** A signature: a written stroke over the line it sits on. */
  sign: (
    <>
      <path d="M2.5 9.5c2-4 3-4.5 4-1s2 2 3-1 1.5-1 2 1" />
      <path d="M2.5 13h11" />
    </>
  ),
  protect: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.8" />
      <path d="M5.75 7V5.25a2.25 2.25 0 0 1 4.5 0V7" />
    </>
  ),
  /** A page with its label peeled off: what the file says about itself, removed. */
  clean: (
    <>
      <path d="M3 2.5h6L13 6.5v7a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 13.5v-9.5A1.5 1.5 0 0 1 3 2.5Z" />
      <path d="M9 2.5v4h4" />
      <path d="m5.5 11.5 4-3M5.5 8.5l4 3" />
    </>
  ),
  /** A marker drawing a bar across a line: what redaction looks like. */
  redact: (
    <>
      <rect x="2" y="9.5" width="12" height="3.5" rx="1" />
      <path d="M4.5 9.5V5a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 11.5 5v4.5" />
      <path d="M6.5 3.5V2.5h3v1" />
    </>
  ),
  export: (
    <>
      <rect x="2" y="2.5" width="7.5" height="11" rx="2" />
      <path d="M12 6.5h2v7h-7v-2" />
    </>
  ),
}

export function ToolIcon({ tool, ...look }: { tool: ToolId } & IconProps) {
  return <Icon {...look}>{MARKS[tool]}</Icon>
}

/**
 * Lets the shared toolbar open the navigation drawer without every tool having
 * to accept and forward a prop it does not care about.
 */
export const ShellContext = createContext<{ openNav: () => void } | null>(null)

/**
 * The three lights a Mac window wears in its top left corner, at the size and
 * spacing the real ones use: 12 across, 8 between, and the group set 20 in from
 * the edge of the window. The fills are the measured approximations of Big
 * Sur's own, each with the half-pixel darker rim that keeps a light circle from
 * dissolving into a light titlebar.
 *
 * Decoration, and honest about it. There is no window to close, so these take
 * no pointer, offer no hover, and are hidden from a screen reader rather than
 * announced as three buttons that do nothing.
 */
function TrafficLights() {
  const lights = [
    { fill: '#ed6a5f', rim: '#e24b41' },
    { fill: '#f6be50', rim: '#e1a73e' },
    { fill: '#61c555', rim: '#2dac2f' },
  ]
  return (
    <div
      aria-hidden="true"
      // The lights belong to a window, and the drawer this list is also the
      // inside of is not one. Hiding the three circles and keeping the bar they
      // sit in left 52px of nothing above the first row of the drawer, so the
      // whole strip goes rather than its contents.
      className="pointer-events-none hidden h-bar shrink-0 items-center gap-2 pl-5 select-none lg:flex"
    >
      {lights.map(({ fill, rim }) => (
        <span
          key={fill}
          className="h-3 w-3 rounded-full"
          style={{ backgroundColor: fill, boxShadow: `inset 0 0 0 0.5px ${rim}` }}
        />
      ))}
    </div>
  )
}

export function Sidebar({
  active,
  onSelect,
  lang,
}: {
  active: ToolId
  onSelect: (id: ToolId) => void
  lang: Lang
}) {
  const t = STRINGS[lang]

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <TrafficLights />

      {/*
          One line a row, an unboxed glyph, and a flat fill for the selection.
          A sidebar is a list of places, and the three things that were here
          instead of that were all noise: a second line under every one of ten
          rows, a grey tile around every icon, and a raised card under the
          selected one. macOS marks the row you are on by filling it, not by
          lifting it off the surface. What the hint used to say is on the tool's
          own screen the moment the row is picked, and on hover in the meantime.
      */}
      <nav className="flex flex-col gap-0.5 px-2 pt-1">
        {TOOL_IDS.map((id) => {
          const current = id === active
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={current ? 'page' : undefined}
              title={t.tools[id].hint}
              className={cx(
                // 8 of nav padding and 8 of row padding put the glyph on the
                // same 16 the logo above it starts at. Two different insets in
                // one column is the kind of misalignment nobody names and
                // everybody sees.
                'flex items-center gap-2 rounded-inner px-2 py-2 text-left',
                'transition-colors duration-150 ease-glass',
                current ? 'bg-accent text-on-accent' : 'hover:bg-fill',
              )}
            >
              {/*
                  Tinted, not filled. The sidebar glyph takes the text colour in
                  macOS; an accent-coloured chip on a translucent panel reads as
                  a badge, and ten badges read as ten alerts.
              */}
              <span
                className={cx(
                  'shrink-0 transition-colors duration-150',
                  current ? 'text-on-accent' : 'text-muted',
                )}
              >
                <ToolIcon tool={id} size={16} stroke={current ? 1.7 : 1.45} />
              </span>
              <span className={cx('text-body truncate', current ? 'font-semibold' : 'font-medium')}>
                {t.tools[id].label}
              </span>
            </button>
          )
        })}
      </nav>

      {/*
        Nothing under the list. The notices this bundle has to carry are linked
        from the page's own footer, and one link in one place is the whole of
        that obligation; a second copy in here was only ever a second thing to
        keep in step.
      */}
      <div className="pb-4" />
    </div>
  )
}
