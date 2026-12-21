import type { PointPath } from '../types'

export interface ContentBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/**
 * Resample an implicitly closed polygon (interleaved Float32Array [x0,y0,...])
 * into `sampleCount` points equally spaced by arc length.
 * The last point connects back to the first; the first point is NOT duplicated.
 */
export function resampleClosedTour(
  points: Float32Array,
  sampleCount: number,
): Float32Array {
  const nOut = Math.max(1, Math.floor(sampleCount))
  const out = new Float32Array(nOut * 2)
  const m = points.length >> 1
  if (m === 0) return out
  if (m === 1) {
    const x = points[0]
    const y = points[1]
    for (let i = 0; i < nOut; i++) {
      out[2 * i] = x
      out[2 * i + 1] = y
    }
    return out
  }

  const cumLen = new Float64Array(m + 1)
  cumLen[0] = 0
  for (let i = 0; i < m; i++) {
    const j = i + 1 === m ? 0 : i + 1
    const dx = points[2 * j] - points[2 * i]
    const dy = points[2 * j + 1] - points[2 * i + 1]
    cumLen[i + 1] = cumLen[i] + Math.hypot(dx, dy)
  }

  const totalLen = cumLen[m]
  if (totalLen <= 1e-12) {
    const x = points[0]
    const y = points[1]
    for (let i = 0; i < nOut; i++) {
      out[2 * i] = x
      out[2 * i + 1] = y
    }
    return out
  }

  const step = totalLen / nOut
  let seg = 0
  for (let i = 0; i < nOut; i++) {
    const target = i * step
    while (seg < m - 1 && cumLen[seg + 1] <= target) {
      seg++
    }
    const segStart = cumLen[seg]
    const segEnd = cumLen[seg + 1]
    const segLen = segEnd - segStart
    const t = segLen > 1e-12 ? (target - segStart) / segLen : 0
    const nextIdx = seg + 1 === m ? 0 : seg + 1

    const x0 = points[2 * seg]
    const y0 = points[2 * seg + 1]
    const x1 = points[2 * nextIdx]
    const y1 = points[2 * nextIdx + 1]

    out[2 * i] = x0 + t * (x1 - x0)
    out[2 * i + 1] = y0 + t * (y1 - y0)
  }

  return out
}

/**
 * Compute content bounding box of a point list.
 * When `imageWidth` and `imageHeight` are provided, snaps to an integer pixel
 * crop rectangle containing all points so the ghost ImageBitmap can be cropped
 * to the exact same box (guaranteeing ghost rect == normalized path bounds).
 */
export function computeContentBox(
  points: Float32Array,
  imageWidth?: number,
  imageHeight?: number,
): ContentBox {
  const m = points.length >> 1
  if (m === 0) {
    return { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (let i = 0; i < m; i++) {
    const x = points[2 * i]
    const y = points[2 * i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  if (imageWidth !== undefined && imageHeight !== undefined) {
    let x0 = Math.max(0, Math.floor(minX))
    let y0 = Math.max(0, Math.floor(minY))
    let x1 = Math.min(imageWidth, Math.ceil(maxX))
    let y1 = Math.min(imageHeight, Math.ceil(maxY))

    if (x1 <= x0) {
      if (x0 < imageWidth) x1 = x0 + 1
      else x0 = Math.max(0, x1 - 1)
    }
    if (y1 <= y0) {
      if (y0 < imageHeight) y1 = y0 + 1
      else y0 = Math.max(0, y1 - 1)
    }
    return { minX: x0, minY: y0, maxX: x1, maxY: y1 }
  }

  return { minX, minY, maxX, maxY }
}

/**
 * Normalize path coordinates to contract:
 * centered at (0, 0), x right, y DOWN, aspect preserved, max(|x|, |y|) <= 0.5.
 */
export function normalizePath(
  xy: Float32Array,
  box: ContentBox,
): { path: PointPath; aspect: number } {
  const n = xy.length >> 1
  const out = new Float32Array(n * 2)

  const w = Math.max(1e-6, box.maxX - box.minX)
  const h = Math.max(1e-6, box.maxY - box.minY)
  const scale = Math.max(w, h)
  const invScale = 1 / scale
  const cx = (box.minX + box.maxX) * 0.5
  const cy = (box.minY + box.maxY) * 0.5

  for (let i = 0; i < n; i++) {
    let nx = (xy[2 * i] - cx) * invScale
    let ny = (xy[2 * i + 1] - cy) * invScale
    if (nx < -0.5) nx = -0.5
    else if (nx > 0.5) nx = 0.5
    if (ny < -0.5) ny = -0.5
    else if (ny > 0.5) ny = 0.5
    out[2 * i] = nx
    out[2 * i + 1] = ny
  }

  return {
    path: { xy: out, n },
    aspect: w / h,
  }
}
