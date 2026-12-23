import {
  createContext,
  useContext,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react'

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

type Variant = 'primary' | 'plain' | 'ghost'

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent shadow-accent hover:brightness-[1.08]',
  plain: 'glass-strong specular text-ink ring-1 ring-line shadow-tile hover:brightness-[1.04]',
  ghost: 'text-muted hover:bg-fill hover:text-ink',
}

/**
 * A rounded rectangle, not a capsule. The pill belongs to the landing page
 * above; inside the window this is a Mac push button, and a Mac push button is
 * 30 tall with about 7 of corner on it.
 */
export function Button({
  variant = 'plain',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex h-control shrink-0 items-center gap-1.5 rounded-inner px-3.5 text-body',
        'font-medium whitespace-nowrap transition-all duration-200 ease-glass select-none',
        // Fingers need a bigger target than a cursor does.
        'touch:h-touch touch:px-4',
        'active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  )
}

/** The caption of the field a control stands in. */
const Caption = createContext<string | undefined>(undefined)

/**
 * A caption beside a control. Deliberately not a <label>: most of these wrap a
 * group of buttons, and a label pointing at several controls names none of them.
 * So the control reads the caption from here, and one that needs more words
 * than fit beside it brings an `aria-label` of its own.
 *
 * It wraps, so on a narrow bar the caption sits above the control it names
 * rather than beside it. Held on one line it was the last thing in the footer
 * that could not give way: a three-option segmented control with a word in
 * front of it is wider than a 320 screen, and the control ran off the edge.
 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-[11px] font-medium tracking-wide text-muted uppercase">{label}</span>
      <Caption value={label}>{children}</Caption>
    </div>
  )
}

export interface Option<T extends string> {
  value: T
  label: string
}

/** One out of several, however it is drawn. */
interface Choice<T extends string> {
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
  'aria-label'?: string
}

/**
 * Equal-width cells so the selected indicator can slide by whole steps, which
 * is a transform rather than a layout measurement.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  'aria-label': name,
}: Choice<T>) {
  const caption = useContext(Caption)
  const index = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  )
  return (
    <div
      role="radiogroup"
      aria-label={name ?? caption}
      className="relative grid max-w-full shrink-0 rounded-capsule bg-fill p-[2px]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="glass-strong specular pointer-events-none absolute top-[2px] bottom-[2px] left-[2px] rounded-capsule shadow-thumb transition-transform duration-300 ease-glass"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
          className={cx(
            'relative h-control-sm touch:h-10 rounded-capsule px-2.5 text-footnote font-medium',
            'transition-colors duration-200',
            option.value === value ? 'text-ink' : 'text-muted hover:text-ink',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** What a box to type in and a box to pick from have in common. */
const BOX =
  'h-[28px] touch:h-touch rounded-inner bg-surface text-body ring-1 ring-line ' +
  'focus:outline-2 focus:outline-offset-0 focus:outline-ink'

export function TextInput({
  className,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & {
  onChange: (value: string) => void
}) {
  return (
    <input
      aria-label={useContext(Caption)}
      onChange={(event) => onChange(event.target.value)}
      className={cx(BOX, 'px-2.5', className)}
      {...rest}
    />
  )
}

/** Native select: five options is past the point a segmented control stays readable. */
export function Select<T extends string>({
  value,
  options,
  onChange,
  'aria-label': name,
}: Choice<T>) {
  const caption = useContext(Caption)
  return (
    <select
      aria-label={name ?? caption}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      className={cx(BOX, 'px-2')}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

/**
 * A quality slider. Native <input type=range>, because dragging, arrow keys,
 * screen readers and the touch target are all already correct in one, and none
 * of them are free to rebuild.
 */
export function Slider({
  value,
  onChange,
  min = 1,
  max = 100,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
}) {
  return (
    <span className="flex items-center gap-2">
      <input
        type="range"
        aria-label={useContext(Caption)}
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className={cx(
          // 24 tall, which is the pointer target floor in WCAG 2.2 SC 2.5.8.
          // The rail keeps its 6px, painted on the track rather than on the box.
          'h-6 w-24 cursor-pointer appearance-none bg-transparent sm:w-32',
          '[&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-capsule',
          '[&::-webkit-slider-runnable-track]:bg-fill',
          '[&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-capsule [&::-moz-range-track]:bg-fill',
          // A webkit thumb sits on top of the track it is given; this centres it.
          '[&::-webkit-slider-thumb]:mt-[-4px]',
          '[&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5',
          '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full',
          '[&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:shadow-thumb',
          '[&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:border-0',
          '[&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-accent',
          'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink',
        )}
      />
      <span className="text-body w-7 shrink-0 text-right tabular-nums">{value}</span>
    </span>
  )
}

/**
 * An on/off control. A checkbox rather than a switch: the label is beside it
 * either way, and a checkbox is the one browsers already announce correctly.
 */
export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="text-body flex min-h-6 cursor-pointer items-center gap-1.5 select-none touch:min-h-11">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-3.5 w-3.5 accent-[var(--color-accent)]"
      />
      {label}
    </label>
  )
}

/** What is worth knowing before the button is pressed. */
export function Notice({ children }: { children: ReactNode }) {
  return <p className="bg-fill text-body rounded-card px-3 py-2 leading-relaxed">{children}</p>
}

/** A line above the files, as wide as the list of them. */
export function Hint({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted text-footnote mx-auto w-full max-w-[720px] px-5 pt-4 sm:px-8">
      {children}
    </p>
  )
}

/* Monochrome line icons on a 16-unit grid, sized to the 13px text baseline. */

export interface IconProps {
  size?: number
  stroke?: number
}

export function Icon({ children, size = 14, stroke = 1.4 }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export const MenuIcon = () => (
  <Icon size={16}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Icon>
)

export const CrossIcon = ({ size = 10, stroke = 2 }: IconProps) => (
  <Icon size={size} stroke={stroke}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
)

export const PlusIcon = () => (
  <Icon>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
)

export const RotateIcon = () => (
  <Icon>
    <path d="M13 8a5 5 0 1 1-1.6-3.7" />
    <path d="M13 2.5V5h-2.5" />
  </Icon>
)

export const TrashIcon = () => (
  <Icon>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5 5 13h6l.5-8.5" />
  </Icon>
)

export const DownloadIcon = () => (
  <Icon>
    <path d="M8 2.5v7.5M5 7.5 8 10.5l3-3M3 13h10" />
  </Icon>
)

export const CheckIcon = () => (
  <Icon>
    <path d="M3.5 8.5 6.5 11.5l6-7" />
  </Icon>
)
