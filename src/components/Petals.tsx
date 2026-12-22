import type { CSSProperties } from 'react'

/** Start (% of width), size (px), fall (s), how far into it at first (0..1). */
const PETALS = [
  [12, 15, 46, 0.1],
  [30, 11, 58, 0.65],
  [47, 14, 52, 0.35],
  [62, 10, 64, 0.85],
  [78, 16, 48, 0.5],
  [92, 12, 56, 0.2],
  [106, 14, 60, 0.75],
]

/** A few petals falling behind the page. CSS moves them, off the main thread, so
 *  playback stays smooth; hidden when the user asks for less motion. */
export function Petals() {
  return (
    <div className="petals" aria-hidden="true">
      {PETALS.map(([left, size, fall, at]) => (
        <i key={left} style={{ left: `${left}%`, width: size, animationDuration: `${fall}s`, animationDelay: `${-fall * at}s` } as CSSProperties}>
          <svg viewBox="0 -9 20 18" style={{ animationDuration: `${fall / 4}s` }}>
            <path d="M0 0C4 -7 14 -9 19 -2.4Q18.6 -.6 17 0Q18.6 .6 19 2.4C14 9 4 7 0 0Z" />
          </svg>
        </i>
      ))}
    </div>
  )
}
