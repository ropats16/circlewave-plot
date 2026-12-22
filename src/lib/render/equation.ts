/**
 * The picture's own Fourier series as text, for the faint overlay on the video:
 *   x(t) = 21.4 cos(t + 1.30) + 8.2 cos(2t − 0.41) + …
 *   y(t) = …
 * t runs over 0..2π. Lengths are for a drawing 100 wide, centered on the curve's
 * mean, y up: plotting the two lines gives the drawing the right way round.
 * Pure.
 */
import type { Epicycle } from '../types'

const MINUS = '\u2212'
const TAU = Math.PI * 2

/** `8.2 cos(2t − 0.41)`, or null when the amplitude rounds to nothing. */
export function formatTerm({ k, r, phase }: Epicycle, scale: number): string | null {
  const amplitude = (r * scale).toFixed(1)
  if (Number(amplitude) === 0) return null
  const angle = Math.atan2(Math.sin(phase), Math.cos(phase)) // -π..π
  const shift = Math.abs(angle).toFixed(2)
  const t = k === 1 ? 't' : `${k}t`
  return `${amplitude} cos(${t}${Number(shift) === 0 ? '' : ` ${angle < 0 ? MINUS : '+'} ${shift}`})`
}

/**
 * One line: `name(t) = ` and as many of the round's terms as `fits` accepts, in
 * order of k, then `+ …` if any were left out. `count` is the round's number of
 * harmonics, which may exceed `arms`.
 */
export function equationLine(
  name: 'x' | 'y',
  arms: readonly Epicycle[],
  count: number,
  scale: number,
  fits: (line: string) => boolean,
): string {
  const terms = arms.map((arm) => formatTerm(name === 'y' ? { ...arm, phase: arm.phase + TAU / 2 } : arm, scale)).filter((t) => t !== null)
  const line = (n: number): string => {
    const more = n < terms.length || count > arms.length
    return `${name}(t) = ${[...terms.slice(0, n), ...(more ? ['\u2026'] : [])].join(' + ') || '0'}`
  }
  let n = Math.min(1, terms.length)
  while (n < terms.length && fits(line(n + 1))) n++
  return line(n)
}
