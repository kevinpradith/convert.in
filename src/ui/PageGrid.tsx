import { useState } from 'react'
import { Button, CheckIcon, CrossIcon, cx } from './kit.tsx'
import { useT } from './i18n.ts'

/**
 * Which tiles are picked out of those there are. Asked of what is there rather
 * than of the ticks, which still name a tile after it has gone.
 */
export function useSelection<T extends { id: string }>(things: T[]) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const picked = things.filter((thing) => ticked.has(thing.id))
  return {
    ids: things.map((thing) => thing.id),
    picked,
    /** What a tool works on: with nothing picked, that is all of them. */
    chosen: picked.length > 0 ? picked : things,
    has: (id: string) => ticked.has(id),
    pick: (ids: string[]) => setTicked(new Set(ids)),
    toggle: (id: string) =>
      setTicked((previous) => {
        const next = new Set(previous)
        if (!next.delete(id)) next.add(id)
        return next
      }),
  }
}

export type Selection = ReturnType<typeof useSelection>

export function SelectAll({ selection: { ids, picked, pick } }: { selection: Selection }) {
  const t = useT()
  const all = picked.length === ids.length
  return (
    <Button variant="ghost" onClick={() => pick(all ? [] : ids)}>
      {all ? t.deselectAll : t.selectAll}
    </Button>
  )
}

export interface Tile {
  id: string
  /** Object URL of the preview image, or empty where the browser hides it. */
  url: string
  caption: string
  /** Degrees, shown on the preview only; the export applies the real rotation. */
  rotation?: number
}

/**
 * Square tiles are not only a look: a rotated image that fits a square box
 * still fits it after a quarter turn, so previews need no scaling maths.
 */
export function PageGrid({
  tiles,
  selection,
  onReorder,
  onRemove,
}: {
  tiles: Tile[]
  selection: Selection
  onReorder?: (dragId: string, overId: string) => void
  onRemove?: (id: string) => void
}) {
  const t = useT()
  const [dragId, setDragId] = useState<string | null>(null)

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-4 p-5">
      {tiles.map((tile, index) => {
        const isSelected = selection.has(tile.id)
        return (
          <div
            key={tile.id}
            draggable={onReorder !== undefined}
            onDragStart={(event) => {
              setDragId(tile.id)
              event.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(event) => {
              event.preventDefault()
              if (dragId && dragId !== tile.id) onReorder?.(dragId, tile.id)
            }}
            onDragEnd={() => setDragId(null)}
            onClick={() => selection.toggle(tile.id)}
            // A tile is a selection toggle, and it was reachable only by mouse:
            // there was no way at all to pick out pages from a keyboard. The
            // range box covers whole spans, but not "these three".
            role="checkbox"
            aria-checked={isSelected}
            aria-label={tile.caption}
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              // Space scrolls the page otherwise, which moves the grid out from
              // under whatever was about to be picked next.
              event.preventDefault()
              selection.toggle(tile.id)
            }}
            className={cx(
              'group cursor-pointer select-none rounded-tile',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              dragId === tile.id && 'opacity-40',
            )}
          >
            <div
              className={cx(
                'relative aspect-square overflow-hidden rounded-tile bg-raised',
                'transition-all duration-200 ease-glass group-hover:-translate-y-0.5',
                isSelected
                  ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface shadow-accent'
                  : 'ring-1 ring-line group-hover:shadow-tile group-hover:ring-accent-ring',
              )}
            >
              {tile.url && (
                <img
                  src={tile.url}
                  alt=""
                  draggable={false}
                  className="h-full w-full rounded-inner object-contain p-1.5 transition-transform duration-300 ease-glass"
                  style={{ transform: `rotate(${tile.rotation ?? 0}deg)` }}
                />
              )}

              <span
                className={cx(
                  'absolute top-1.5 left-1.5 grid h-[18px] min-w-[18px] place-items-center',
                  'rounded-capsule px-1 text-[10px] font-semibold tabular-nums transition-colors',
                  isSelected
                    ? 'bg-accent text-on-accent'
                    : 'glass-strong text-muted ring-1 ring-line',
                )}
              >
                {isSelected ? <CheckIcon /> : index + 1}
              </span>

              {onRemove && (
                <button
                  type="button"
                  aria-label={`${t.remove} ${tile.caption}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    onRemove(tile.id)
                  }}
                  className={cx(
                    'absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-capsule',
                    'glass-strong text-muted opacity-0 ring-1 ring-line transition-opacity duration-150',
                    'group-hover:opacity-100 hover:text-ink focus-visible:opacity-100',
                    // Nothing reveals on hover when there is no hover.
                    'touch:h-7 touch:w-7 touch:opacity-100',
                  )}
                >
                  <CrossIcon size={9} />
                </button>
              )}
            </div>

            <p className="text-muted text-caption mt-1.5 truncate px-0.5" title={tile.caption}>
              {tile.caption}
            </p>
          </div>
        )
      })}
    </div>
  )
}

/** Move `dragId` to where `overId` currently sits, keeping everything else in order. */
export function reorder<T extends { id: string }>(items: T[], dragId: string, overId: string): T[] {
  const from = items.findIndex((item) => item.id === dragId)
  const to = items.findIndex((item) => item.id === overId)
  if (from === -1 || to === -1 || from === to) return items
  const next = [...items]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
