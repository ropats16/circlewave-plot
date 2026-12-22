/**
 * Sub-pixel centerline polish for skeleton edge chains:
 * 1. `buildInkCoverage`: soft 0..1 ink coverage from the thresholded grayscale.
 * 2. `refineCenterline`: shift each chain point along its normal to the
 *    coverage-weighted centroid of the stroke cross-section.
 * 3. `smoothChain`: corner-preserving Gaussian smoothing with fixed endpoints.
 *
 * All functions are pure and DOM-free. Chains are interleaved [x0,y0,...] in
 * source pixel coordinates (pixel centers at +0.5).
 */

export interface InkMap {
  /** Ink coverage per pixel, 0 = background, 1 = solid ink. */
  cov: Float32Array
  width: number
  height: number
}

/**
 * Soft ink coverage from a grayscale image where ink is DARK (`<= cutoff`).
 * Linear ramp centered on `cutoff`: 1 at the typical ink level, 0.5 at the
 * cutoff, 0 at the mirrored level above it (capped at the background level).
 */
export function buildInkCoverage(
  gray: Uint8Array,
  width: number,
  height: number,
  cutoff: number,
): InkMap {
  const n = width * height
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) hist[gray[i]]++

  let inkCount = 0
  let bgCount = 0
  for (let v = 0; v < 256; v++) {
    if (v <= cutoff) inkCount += hist[v]
    else bgCount += hist[v]
  }

  // Ink level: 25th percentile of ink pixels. Background: median of the rest.
  let lo = cutoff
  if (inkCount > 0) {
    const target = inkCount * 0.25
    let acc = 0
    for (let v = 0; v <= cutoff; v++) {
      acc += hist[v]
      if (acc >= target) {
        lo = v
        break
      }
    }
  }
  let bg = 255
  if (bgCount > 0) {
    const target = bgCount * 0.5
    let acc = 0
    for (let v = cutoff + 1; v < 256; v++) {
      acc += hist[v]
      if (acc >= target) {
        bg = v
        break
      }
    }
  }

  let hi = Math.min(bg, 2 * cutoff - lo)
  if (hi <= cutoff) hi = cutoff + 1
  if (lo >= cutoff) lo = cutoff - 1
  const inv = 1 / (hi - lo)

  const lut = new Float32Array(256)
  for (let v = 0; v < 256; v++) {
    const c = (hi - v) * inv
    lut[v] = c <= 0 ? 0 : c >= 1 ? 1 : c
  }
  const cov = new Float32Array(n)
  for (let i = 0; i < n; i++) cov[i] = lut[gray[i]]
  return { cov, width, height }
}

/** Bilinear coverage at continuous coords (pixel centers at +0.5). */
function sampleCov(ink: InkMap, px: number, py: number): number {
  const { cov, width, height } = ink
  const fx = px - 0.5
  const fy = py - 0.5
  if (fx < 0 || fy < 0 || fx > width - 1 || fy > height - 1) return 0
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const x1 = x0 + 1 < width ? x0 + 1 : x0
  const y1 = y0 + 1 < height ? y0 + 1 : y0
  const tx = fx - x0
  const ty = fy - y0
  const r0 = y0 * width
  const r1 = y1 * width
  const a = cov[r0 + x0] + (cov[r0 + x1] - cov[r0 + x0]) * tx
  const b = cov[r1 + x0] + (cov[r1 + x1] - cov[r1 + x0]) * tx
  return a + (b - a) * ty
}

export interface RefineOptions {
  /** Max half-width of the stroke cross-section probed (px). Default 4. */
  radius?: number
  /** Max shift applied to any point (px). Default 1. */
  maxShift?: number
  /** Points within this many samples of a fixed end fade their shift to 0. Default 3. */
  taper?: number
  /** Treat chain as a closed loop (last point duplicates first). Default false. */
  closed?: boolean
}

/**
 * Move every interior chain point along its local normal to the
 * coverage-weighted centroid of the stroke cross-section. Points whose
 * cross-section does not exit the ink within `radius` on both sides (solid
 * fills, junction crossings) are left unchanged. Endpoints never move for open
 * chains; for closed chains every point (incl. the duplicated anchor) may move.
 */
export function refineCenterline(
  pts: Float32Array,
  ink: InkMap,
  options: RefineOptions = {},
): Float32Array {
  const n = pts.length >> 1
  const out = new Float32Array(pts)
  if (n < 3) return out

  const radius = options.radius ?? 4
  const maxShift = options.maxShift ?? 1
  const taper = Math.max(1, options.taper ?? 3)
  const closed = options.closed ?? false
  const step = 0.5
  const k = 3
  const m = closed ? n - 1 : n // unique points

  const at = (i: number): number => {
    if (closed) return ((i % m) + m) % m
    return i < 0 ? 0 : i >= n ? n - 1 : i
  }

  const first = closed ? 0 : 1
  const last = closed ? m - 1 : n - 2
  for (let i = first; i <= last; i++) {
    const a = at(i - k)
    const b = at(i + k)
    let tx = pts[2 * b] - pts[2 * a]
    let ty = pts[2 * b + 1] - pts[2 * a + 1]
    const tl = Math.hypot(tx, ty)
    if (tl < 1e-6) continue
    tx /= tl
    ty /= tl
    const nx = -ty
    const ny = tx
    const px = pts[2 * i]
    const py = pts[2 * i + 1]

    const c0 = sampleCov(ink, px, py)
    if (c0 < 0.25) continue

    let sumW = c0
    let sumWT = 0
    let ok = true
    for (let side = -1; side <= 1 && ok; side += 2) {
      let prev = c0
      let exited = false
      for (let t = step; t <= radius + 1e-9; t += step) {
        const c = sampleCov(ink, px + side * t * nx, py + side * t * ny)
        // Exit when coverage drops out, or starts rising into a neighbor stroke.
        if (c < 0.1 || c > prev + 0.15) {
          exited = true
          break
        }
        sumW += c
        sumWT += side * t * c
        prev = c
      }
      if (!exited) ok = false
    }
    if (!ok || sumW <= 1e-9) continue

    let off = sumWT / sumW
    if (off > maxShift) off = maxShift
    else if (off < -maxShift) off = -maxShift
    if (!closed) {
      const d = Math.min(i, n - 1 - i)
      if (d < taper) off *= d / taper
    }
    out[2 * i] = px + off * nx
    out[2 * i + 1] = py + off * ny
  }
  if (closed) {
    out[2 * (n - 1)] = out[0]
    out[2 * (n - 1) + 1] = out[1]
  }
  return out
}

/**
 * Stroke center and width at every chain point. From each point the profile
 * along the local normal is first climbed to the nearest ink ridge (skeleton
 * pixels often sit on the stroke's edge), then walked out to where the ink ends
 * or starts rising into a neighbouring stroke; the center is the centroid of
 * the ink above that floor. Width is 0 where no clean cross-section exists
 * (solid fills, crossings); such points follow their neighbours' offset.
 */
export function measureCenterline(
  pts: Float32Array,
  ink: InkMap,
  closed: boolean,
  /** Rough stroke width (px), sizes the probe and the normal window. */
  strokeWidth = 3,
): { pts: Float32Array; width: Float32Array } {
  const n = pts.length >> 1
  const out = new Float32Array(pts)
  const width = new Float32Array(n)
  if (n < 2) return { pts: out, width }
  const m = closed ? n - 1 : n
  const step = 0.5
  const radius = Math.max(12, 1.5 * strokeWidth)
  const maxShift = Math.max(2, strokeWidth / 4)
  const span = Math.max(3, Math.round(strokeWidth / 2))
  const at = (i: number): number => (closed ? ((i % m) + m) % m : i < 0 ? 0 : i >= n ? n - 1 : i)
  const offset = new Float32Array(m).fill(NaN)
  const normal = new Float32Array(2 * m)
  const cs: number[] = []
  const ts: number[] = []
  for (let i = 0; i < m; i++) {
    const a = at(i - span)
    const b = at(i + span)
    const tx = pts[2 * b] - pts[2 * a]
    const ty = pts[2 * b + 1] - pts[2 * a + 1]
    const tl = Math.hypot(tx, ty)
    if (tl < 1e-6) continue
    const nx = -ty / tl
    const ny = tx / tl
    normal[2 * i] = nx
    normal[2 * i + 1] = ny
    const px = pts[2 * i]
    const py = pts[2 * i + 1]
    let t0 = 0
    const c0 = sampleCov(ink, px, py)
    let peak = c0
    for (let dir = -1; dir <= 1 && c0 < 0.999; dir += 2) {
      let c = c0
      for (let t = step; t <= 1.5; t += step) {
        const v = sampleCov(ink, px + dir * t * nx, py + dir * t * ny)
        if (v < c) break
        c = v
        if (v > peak + 1e-3) {
          peak = v
          t0 = dir * t
        }
      }
    }
    if (peak < 0.25) continue
    cs.length = ts.length = 0
    cs.push(peak)
    ts.push(t0)
    let floor = 0
    let ok = true
    for (let dir = -1; dir <= 1 && ok; dir += 2) {
      let low = peak
      let exited = false
      for (let t = step; t <= radius; t += step) {
        const v = sampleCov(ink, px + (t0 + dir * t) * nx, py + (t0 + dir * t) * ny)
        if (v < 0.12 * peak) {
          low = 0
          exited = true
          break
        }
        if (v > low + 0.08 && low < 0.8 * peak) {
          exited = true
          break
        }
        if (v < low) low = v
        cs.push(v)
        ts.push(t0 + dir * t)
      }
      if (!exited) ok = false
      if (low > floor) floor = low
    }
    if (!ok) continue
    let sw = 0
    let st = 0
    let area = 0
    for (let k = 0; k < cs.length; k++) {
      area += cs[k]
      const w = cs[k] - floor
      if (w <= 0) continue
      sw += w
      st += w * ts[k]
    }
    if (sw <= 1e-9) continue
    const off = st / sw
    if (Math.abs(off) > maxShift) continue
    offset[i] = off
    width[i] = area * step
  }
  // The offset varies slowly along a stroke: fill dropouts and replace jumps
  // (a neighbour briefly merging in) with the local median.
  const near = new Float64Array(9)
  for (let i = 0; i < m; i++) {
    let count = 0
    for (let j = i - 4; j <= i + 4; j++) {
      const k = closed ? ((j % m) + m) % m : j
      if (k < 0 || k >= m) continue
      const v = offset[k]
      if (v !== v) continue
      let q = count++
      while (q > 0 && near[q - 1] > v) near[q] = near[--q]
      near[q] = v
    }
    if (count === 0) continue
    const mid = near[count >> 1]
    const off = Math.abs(offset[i] - mid) <= 0.4 ? offset[i] : mid
    out[2 * i] = pts[2 * i] + off * normal[2 * i]
    out[2 * i + 1] = pts[2 * i + 1] + off * normal[2 * i + 1]
  }
  if (closed) {
    out[2 * m] = out[0]
    out[2 * m + 1] = out[1]
    width[m] = width[0]
  }
  return { pts: out, width }
}

export interface SmoothOptions {
  /** Gaussian sigma in samples (~px for pixel chains). Default 1.5. */
  sigma?: number
  /** Turning angle (degrees, measured over ~2 sigma) above which a point is a
   *  corner and kept fixed. Default 50. */
  cornerAngle?: number
  /** Closed loop (last point duplicates first); anchor may move. Default false. */
  closed?: boolean
}

/** Indices of corner points (local maxima of turning angle above threshold). */
export function findCorners(
  pts: Float32Array,
  closed: boolean,
  span: number,
  cornerAngleDeg: number,
): number[] {
  const n = pts.length >> 1
  const m = closed ? n - 1 : n
  if (m < 2 * span + 1) return []
  const cosThr = Math.cos((cornerAngleDeg * Math.PI) / 180)
  const cosA = new Float32Array(m).fill(1)
  const wrap = (i: number): number => ((i % m) + m) % m

  const lo = closed ? 0 : span
  const hi = closed ? m - 1 : m - 1 - span
  for (let i = lo; i <= hi; i++) {
    const a = closed ? wrap(i - span) : i - span
    const b = closed ? wrap(i + span) : i + span
    const v1x = pts[2 * i] - pts[2 * a]
    const v1y = pts[2 * i + 1] - pts[2 * a + 1]
    const v2x = pts[2 * b] - pts[2 * i]
    const v2y = pts[2 * b + 1] - pts[2 * i + 1]
    const l1 = Math.hypot(v1x, v1y)
    const l2 = Math.hypot(v2x, v2y)
    if (l1 < 1e-6 || l2 < 1e-6) continue
    cosA[i] = (v1x * v2x + v1y * v2y) / (l1 * l2)
  }

  const corners: number[] = []
  for (let i = lo; i <= hi; i++) {
    const c = cosA[i]
    if (c > cosThr) continue
    // Local maximum of turning angle (minimum cosine) within +-span; ties -> first.
    let isMax = true
    for (let d = -span; d <= span && isMax; d++) {
      if (d === 0) continue
      const j = closed ? wrap(i + d) : i + d
      if (j < 0 || j >= m) continue
      if (cosA[j] < c || (cosA[j] === c && d < 0)) isMax = false
    }
    if (!isMax) continue
    // A corner turns all at once; a tight curve keeps turning. Skip points
    // whose turn grows in proportion when measured twice as wide.
    const wide = 2 * span
    if (closed ? m > 2 * wide : i >= wide && i + wide < m) {
      const a = closed ? wrap(i - wide) : i - wide
      const b = closed ? wrap(i + wide) : i + wide
      const v1x = pts[2 * i] - pts[2 * a]
      const v1y = pts[2 * i + 1] - pts[2 * a + 1]
      const v2x = pts[2 * b] - pts[2 * i]
      const v2y = pts[2 * b + 1] - pts[2 * i + 1]
      const turn = Math.acos(Math.max(-1, Math.min(1, c)))
      const wideTurn = Math.abs(Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y))
      if (turn < 1.4 && wideTurn > 1.5 * turn) continue
    }
    corners.push(i)
  }
  return corners
}

function gaussianKernel(sigma: number): Float64Array {
  const h = Math.max(1, Math.ceil(3 * sigma))
  const w = new Float64Array(2 * h + 1)
  let s = 0
  for (let d = -h; d <= h; d++) {
    const v = Math.exp((-d * d) / (2 * sigma * sigma))
    w[d + h] = v
    s += v
  }
  for (let i = 0; i < w.length; i++) w[i] /= s
  return w
}

/**
 * Smooth `src[a..b]` (inclusive, open, ends fixed) into `dst`, using odd
 * (point) reflection about each fixed end so the ends stay exact and nearby
 * points still get a full, unbiased window.
 */
function smoothOpenRange(
  src: Float32Array,
  dst: Float32Array,
  a: number,
  b: number,
  kernel: Float64Array,
): void {
  const h = (kernel.length - 1) >> 1
  const ax = src[2 * a]
  const ay = src[2 * a + 1]
  const bx = src[2 * b]
  const by = src[2 * b + 1]
  dst[2 * a] = ax
  dst[2 * a + 1] = ay
  dst[2 * b] = bx
  dst[2 * b + 1] = by
  for (let j = a + 1; j < b; j++) {
    let sx = 0
    let sy = 0
    for (let d = -h; d <= h; d++) {
      const w = kernel[d + h]
      let idx = j + d
      let qx: number
      let qy: number
      if (idx < a) {
        idx = Math.min(b, 2 * a - idx)
        qx = 2 * ax - src[2 * idx]
        qy = 2 * ay - src[2 * idx + 1]
      } else if (idx > b) {
        idx = Math.max(a, 2 * b - idx)
        qx = 2 * bx - src[2 * idx]
        qy = 2 * by - src[2 * idx + 1]
      } else {
        qx = src[2 * idx]
        qy = src[2 * idx + 1]
      }
      sx += w * qx
      sy += w * qy
    }
    dst[2 * j] = sx
    dst[2 * j + 1] = sy
  }
}

/**
 * Corner-preserving Gaussian smoothing of a chain.
 * - Open chains: first and last points are fixed exactly.
 * - Corners (turning angle > `cornerAngle`) are fixed and split the chain into
 *   independently smoothed runs, so sharp features stay sharp.
 * - Closed chains without corners are smoothed cyclically.
 */
export function smoothChain(pts: Float32Array, options: SmoothOptions = {}): Float32Array {
  const n = pts.length >> 1
  const sigma = options.sigma ?? 1.5
  const closed = options.closed ?? false
  if (n < 3 || sigma <= 0) return new Float32Array(pts)

  const kernel = gaussianKernel(sigma)
  const span = Math.max(2, Math.round(2 * sigma))
  const corners = findCorners(pts, closed, span, options.cornerAngle ?? 50)

  if (!closed) {
    const out = new Float32Array(n * 2)
    const fixed = [0, ...corners.filter((c) => c > 0 && c < n - 1), n - 1]
    for (let s = 0; s + 1 < fixed.length; s++) {
      smoothOpenRange(pts, out, fixed[s], fixed[s + 1], kernel)
    }
    return out
  }

  // Closed: work on the m unique points.
  const m = n - 1
  if (m < 3) return new Float32Array(pts)
  if (corners.length === 0) {
    const h = (kernel.length - 1) >> 1
    const out = new Float32Array(n * 2)
    for (let j = 0; j < m; j++) {
      let sx = 0
      let sy = 0
      for (let d = -h; d <= h; d++) {
        const idx = (((j + d) % m) + m) % m
        sx += kernel[d + h] * pts[2 * idx]
        sy += kernel[d + h] * pts[2 * idx + 1]
      }
      out[2 * j] = sx
      out[2 * j + 1] = sy
    }
    out[2 * m] = out[0]
    out[2 * m + 1] = out[1]
    return out
  }

  // Rotate so the first corner sits at index 0, smooth as open with fixed
  // corners (incl. both ends), then rotate back.
  const r = corners[0]
  const rot = new Float32Array(n * 2)
  for (let j = 0; j <= m; j++) {
    const src = (r + j) % m
    rot[2 * j] = pts[2 * src]
    rot[2 * j + 1] = pts[2 * src + 1]
  }
  const fixed = [0, ...corners.slice(1).map((c) => c - r), m]
  const sm = new Float32Array(n * 2)
  for (let s = 0; s + 1 < fixed.length; s++) {
    smoothOpenRange(rot, sm, fixed[s], fixed[s + 1], kernel)
  }
  const out = new Float32Array(n * 2)
  for (let j = 0; j < m; j++) {
    const dst = (r + j) % m
    out[2 * dst] = sm[2 * j]
    out[2 * dst + 1] = sm[2 * j + 1]
  }
  out[2 * m] = out[0]
  out[2 * m + 1] = out[1]
  return out
}
