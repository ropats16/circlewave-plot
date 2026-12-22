/**
 * How bold the line may be: thick for a simple drawing, thinner where strokes
 * run close together, so dense art stays readable instead of filling in.
 */
import type { PointPath } from '../types'

const CELLS = 256
/** Side of the neighbourhood looked at, in cells (6% of the drawing). */
const WINDOW = 15
/** The busiest fifth of the drawing decides. */
const BUSY = 0.8

/**
 * Typical distance between neighbouring strokes in the busy parts of a drawing,
 * in normalized units. At most about `WINDOW / CELLS` (a lone stroke). Going over
 * the same stroke twice counts once.
 */
export function strokeSpacing({ xy, n }: PointPath): number {
  const size = CELLS + 2
  const ink = new Uint8Array(size * size)
  const cell = (v: number): number => Math.min(size - 1, Math.max(0, Math.floor((v + 0.5) * CELLS) + 1))
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const [x0, y0, x1, y1] = [xy[2 * i], xy[2 * i + 1], xy[2 * j], xy[2 * j + 1]]
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * CELLS))
    for (let s = 0; s < steps; s++) {
      ink[cell(y0 + ((y1 - y0) * s) / steps) * size + cell(x0 + ((x1 - x0) * s) / steps)] = 1
    }
  }
  const W = size + 1
  const sum = new Int32Array(W * W)
  for (let y = 0; y < size; y++) {
    let row = 0
    for (let x = 0; x < size; x++) {
      row += ink[y * size + x]
      sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row
    }
  }
  const half = (WINDOW - 1) / 2
  const counts: number[] = []
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!ink[y * size + x]) continue
      const [x0, y0] = [Math.max(0, x - half), Math.max(0, y - half)]
      const [x1, y1] = [Math.min(size, x + half + 1), Math.min(size, y + half + 1)]
      counts.push(sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0])
    }
  }
  if (!counts.length) return WINDOW / CELLS
  counts.sort((a, b) => a - b)
  return (WINDOW * WINDOW) / Math.max(WINDOW, counts[Math.floor((counts.length - 1) * BUSY)]) / CELLS
}

/** Share of the space between strokes the line may take. */
const FILL = 0.35
/** Thinnest line, px at 1080. */
const MIN_WIDTH = 2.3

/** Line width in px. `spacing`: from `strokeSpacing`; `scale`: px per normalized
 *  unit; `boldest`: px at 1080. */
export function lineWidth(spacing: number, scale: number, unit: number, boldest: number): number {
  const k = unit / 1080
  return Math.min(boldest * k, Math.max(MIN_WIDTH * k, spacing * scale * FILL))
}

/** Coverage (line width over spacing) at which bloom has full strength. */
const OPEN = 0.15

/** 0..1: weaker bloom where lines already cover much of the area, or the light
 *  of neighbouring strokes adds up to plain white. */
export function bloomStrength(width: number, spacing: number, scale: number): number {
  const coverage = width / Math.max(1e-6, spacing * scale)
  return Math.min(1, (OPEN / coverage) ** 1.5)
}
