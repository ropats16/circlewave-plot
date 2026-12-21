/**
 * Piecewise cubic Bézier fitting of digitized curves (Schneider, "An Algorithm
 * for Automatically Fitting Digitized Curves", Graphics Gems 1990), adapted for
 * skeleton edge chains:
 * - Endpoints are kept exactly; interior splits are G1 (shared tangent).
 * - Optional end tangents let a stroke pass smoothly through a junction.
 * - Corners split the chain so sharp features stay sharp.
 * - The fitted curve is flattened at a near-uniform arc-length step.
 *
 * Pure and DOM-free. Chains are interleaved [x0,y0,...] in pixel coordinates.
 */

import { findCorners } from './smooth'

export interface FitOptions {
  /** Max distance (px) between any input point and the fitted curve. Default 0.7. */
  tolerance?: number
  /** Turning angle (deg) treated as a corner (default 50). */
  cornerAngle?: number
  /** Window (samples) over which corners are measured (default 3). */
  cornerSpan?: number
  /** Output sampling step along the curve (px). Default 0.75. */
  step?: number
  /** Closed loop (last point duplicates first). Default false. */
  closed?: boolean
  /** Unit tangent at the start, pointing INTO the chain. */
  startTangent?: [number, number] | null
  /** Unit tangent at the end, pointing BACK into the chain. */
  endTangent?: [number, number] | null
}

/** Cubic Bézier control points [p0x,p0y,p1x,p1y,p2x,p2y,p3x,p3y]. */
export type Cubic = Float64Array

const EPS = 1e-12

function norm(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y)
  return l < EPS ? [0, 0] : [x / l, y / l]
}

/**
 * Tangent at `i` pointing toward increasing index (dir=+1) or decreasing
 * (dir=-1), from the point ~`reach` px away along the chain, bounded by [lo, hi].
 */
function sideTangent(
  d: Float64Array,
  i: number,
  dir: 1 | -1,
  lo: number,
  hi: number,
  reach: number,
): [number, number] {
  const x0 = d[2 * i]
  const y0 = d[2 * i + 1]
  let j = i + dir
  let best: [number, number] = [0, 0]
  while (j >= lo && j <= hi) {
    const dx = d[2 * j] - x0
    const dy = d[2 * j + 1] - y0
    best = norm(dx, dy)
    if (Math.hypot(dx, dy) >= reach) break
    j += dir
  }
  return best
}

/**
 * Robust unit direction leaving chain end `i` (dir=+1: toward higher indices),
 * pointing into the chain: principal axis of the points within `reach` px of
 * the end (the end point itself excluded, so an off-center end such as an
 * unrefined node pixel does not tilt it).
 */
export function endTangent(
  d: ArrayLike<number>,
  i: number,
  dir: 1 | -1,
  lo: number,
  hi: number,
  reach: number,
): [number, number] {
  const x0 = d[2 * i]
  const y0 = d[2 * i + 1]
  let sx = 0
  let sy = 0
  let c = 0
  let fx = 0
  let fy = 0
  const r2 = reach * reach
  for (let j = i + dir; j >= lo && j <= hi; j += dir) {
    const dx = d[2 * j] - x0
    const dy = d[2 * j + 1] - y0
    const dd = dx * dx + dy * dy
    if (dd > r2 && c > 0) break
    sx += d[2 * j]
    sy += d[2 * j + 1]
    fx = dx
    fy = dy
    c++
  }
  if (c === 0) return [0, 0]
  const fallback = norm(fx, fy)
  if (c < 3) return fallback
  const mx = sx / c
  const my = sy / c
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (let j = i + dir, k = 0; k < c; j += dir, k++) {
    const dx = d[2 * j] - mx
    const dy = d[2 * j + 1] - my
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }
  // Principal eigenvector of [[sxx, sxy], [sxy, syy]].
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  let tx = Math.cos(th)
  let ty = Math.sin(th)
  if (tx * fallback[0] + ty * fallback[1] < 0) {
    tx = -tx
    ty = -ty
  }
  return [tx, ty]
}

function bez(b: Cubic, t: number, out: number[]): void {
  const mt = 1 - t
  const a = mt * mt * mt
  const c = 3 * mt * mt * t
  const e = 3 * mt * t * t
  const f = t * t * t
  out[0] = a * b[0] + c * b[2] + e * b[4] + f * b[6]
  out[1] = a * b[1] + c * b[3] + e * b[5] + f * b[7]
}

function chordParams(d: Float64Array, first: number, last: number): Float64Array {
  const u = new Float64Array(last - first + 1)
  for (let i = first + 1; i <= last; i++) {
    u[i - first] =
      u[i - first - 1] + Math.hypot(d[2 * i] - d[2 * i - 2], d[2 * i + 1] - d[2 * i - 1])
  }
  const total = u[u.length - 1]
  if (total < EPS) {
    for (let i = 0; i < u.length; i++) u[i] = i / Math.max(1, u.length - 1)
  } else {
    for (let i = 0; i < u.length; i++) u[i] /= total
  }
  return u
}

function generateBezier(
  d: Float64Array,
  first: number,
  last: number,
  u: Float64Array,
  t1: [number, number],
  t2: [number, number],
): Cubic {
  const p0x = d[2 * first]
  const p0y = d[2 * first + 1]
  const p3x = d[2 * last]
  const p3y = d[2 * last + 1]
  let c00 = 0
  let c01 = 0
  let c11 = 0
  let x0 = 0
  let x1 = 0
  for (let i = 0; i < u.length; i++) {
    const t = u[i]
    const mt = 1 - t
    const b0 = mt * mt * mt
    const b1 = 3 * mt * mt * t
    const b2 = 3 * mt * t * t
    const b3 = t * t * t
    const a1x = t1[0] * b1
    const a1y = t1[1] * b1
    const a2x = t2[0] * b2
    const a2y = t2[1] * b2
    c00 += a1x * a1x + a1y * a1y
    c01 += a1x * a2x + a1y * a2y
    c11 += a2x * a2x + a2y * a2y
    const k = first + i
    const tx = d[2 * k] - (p0x * (b0 + b1) + p3x * (b2 + b3))
    const ty = d[2 * k + 1] - (p0y * (b0 + b1) + p3y * (b2 + b3))
    x0 += a1x * tx + a1y * ty
    x1 += a2x * tx + a2y * ty
  }
  const det = c00 * c11 - c01 * c01
  const seg = Math.hypot(p3x - p0x, p3y - p0y)
  let al = 0
  let ar = 0
  if (Math.abs(det) > 1e-12) {
    al = (x0 * c11 - x1 * c01) / det
    ar = (c00 * x1 - c01 * x0) / det
  }
  // Degenerate or wild solutions (overshoot loops) fall back to the
  // Wu/Barsky heuristic of a third of the chord.
  const lim = 2 * seg
  if (!(al > 1e-6 * seg) || !(ar > 1e-6 * seg) || al > lim || ar > lim) {
    al = seg / 3
    ar = seg / 3
  }
  return Float64Array.of(
    p0x,
    p0y,
    p0x + t1[0] * al,
    p0y + t1[1] * al,
    p3x + t2[0] * ar,
    p3y + t2[1] * ar,
    p3x,
    p3y,
  )
}

/** Max squared distance between data and curve at params; returns [err, index]. */
function maxError(
  d: Float64Array,
  first: number,
  last: number,
  b: Cubic,
  u: Float64Array,
): [number, number] {
  const p = [0, 0]
  let maxD = 0
  let split = (first + last) >> 1
  for (let i = first + 1; i < last; i++) {
    bez(b, u[i - first], p)
    const dd = (p[0] - d[2 * i]) ** 2 + (p[1] - d[2 * i + 1]) ** 2
    if (dd > maxD) {
      maxD = dd
      split = i
    }
  }
  return [maxD, split]
}

/** One Newton-Raphson step per parameter toward the closest curve point. */
function reparameterize(
  d: Float64Array,
  first: number,
  b: Cubic,
  u: Float64Array,
): Float64Array {
  const out = new Float64Array(u.length)
  for (let i = 0; i < u.length; i++) {
    const t = u[i]
    const mt = 1 - t
    const px = d[2 * (first + i)]
    const py = d[2 * (first + i) + 1]
    // Q(t), Q'(t), Q''(t)
    const qx =
      mt * mt * mt * b[0] + 3 * mt * mt * t * b[2] + 3 * mt * t * t * b[4] + t * t * t * b[6]
    const qy =
      mt * mt * mt * b[1] + 3 * mt * mt * t * b[3] + 3 * mt * t * t * b[5] + t * t * t * b[7]
    const d1x =
      3 * (mt * mt * (b[2] - b[0]) + 2 * mt * t * (b[4] - b[2]) + t * t * (b[6] - b[4]))
    const d1y =
      3 * (mt * mt * (b[3] - b[1]) + 2 * mt * t * (b[5] - b[3]) + t * t * (b[7] - b[5]))
    const d2x = 6 * (mt * (b[4] - 2 * b[2] + b[0]) + t * (b[6] - 2 * b[4] + b[2]))
    const d2y = 6 * (mt * (b[5] - 2 * b[3] + b[1]) + t * (b[7] - 2 * b[5] + b[3]))
    const num = (qx - px) * d1x + (qy - py) * d1y
    const den = d1x * d1x + d1y * d1y + (qx - px) * d2x + (qy - py) * d2y
    let nt = Math.abs(den) < EPS ? t : t - num / den
    if (!(nt >= 0)) nt = 0
    else if (nt > 1) nt = 1
    out[i] = nt
  }
  // Keep parameters monotone so the error metric stays meaningful.
  for (let i = 1; i < out.length; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1]
  out[0] = 0
  out[out.length - 1] = 1
  return out
}

/**
 * Principal axis of the points within `reach` px of `i` (chain-contiguous,
 * bounded by [lo, hi]). Orients it like `tc` (updated in place) and moves
 * point `i` toward the axis line through the window centroid.
 */
function localAxis(
  d: Float64Array,
  i: number,
  lo: number,
  hi: number,
  reach: number,
  tc: [number, number],
  maxShift: number,
): void {
  const x0 = d[2 * i]
  const y0 = d[2 * i + 1]
  const r2 = reach * reach
  let a = i
  while (a - 1 >= lo && (d[2 * a - 2] - x0) ** 2 + (d[2 * a - 1] - y0) ** 2 <= r2) a--
  let b = i
  while (b + 1 <= hi && (d[2 * b + 2] - x0) ** 2 + (d[2 * b + 3] - y0) ** 2 <= r2) b++
  if (b - a < 4) return
  let mx = 0
  let my = 0
  for (let j = a; j <= b; j++) {
    mx += d[2 * j]
    my += d[2 * j + 1]
  }
  const c = b - a + 1
  mx /= c
  my /= c
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (let j = a; j <= b; j++) {
    const dx = d[2 * j] - mx
    const dy = d[2 * j + 1] - my
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }
  // Only trust a clearly elongated window (not a tight bend).
  const tr = sxx + syy
  const det = sxx * syy - sxy * sxy
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det))
  const l1 = tr / 2 + disc
  const l2 = tr / 2 - disc
  if (l1 <= 0 || l2 > 0.1 * l1) return
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  let tx = Math.cos(th)
  let ty = Math.sin(th)
  if (tx * tc[0] + ty * tc[1] < 0) {
    tx = -tx
    ty = -ty
  }
  tc[0] = tx
  tc[1] = ty
  // Snap onto the axis, moving at most `maxShift` (keeps the error bound).
  const off = (x0 - mx) * -ty + (y0 - my) * tx
  const k = Math.max(-maxShift, Math.min(maxShift, off))
  d[2 * i] = x0 + k * ty
  d[2 * i + 1] = y0 - k * tx
}

function fitRange(
  d: Float64Array,
  o: Float64Array,
  first: number,
  last: number,
  t1: [number, number],
  t2: [number, number],
  tol2: number,
  out: Cubic[],
  depth: number,
): void {
  const nPts = last - first + 1
  if (nPts === 2) {
    const seg = Math.hypot(d[2 * last] - d[2 * first], d[2 * last + 1] - d[2 * first + 1]) / 3
    out.push(
      Float64Array.of(
        d[2 * first],
        d[2 * first + 1],
        d[2 * first] + t1[0] * seg,
        d[2 * first + 1] + t1[1] * seg,
        d[2 * last] + t2[0] * seg,
        d[2 * last + 1] + t2[1] * seg,
        d[2 * last],
        d[2 * last + 1],
      ),
    )
    return
  }
  let u = chordParams(d, first, last)
  let b = generateBezier(d, first, last, u, t1, t2)
  let [err, split] = maxError(o, first, last, b, u)
  if (err <= tol2) {
    out.push(b)
    return
  }
  if (err <= tol2 * 16) {
    for (let it = 0; it < 6; it++) {
      u = reparameterize(d, first, b, u)
      b = generateBezier(d, first, last, u, t1, t2)
      ;[err, split] = maxError(o, first, last, b, u)
      if (err <= tol2) {
        out.push(b)
        return
      }
    }
  }
  if (depth > 40) {
    out.push(b)
    return
  }
  if (split <= first) split = first + 1
  if (split >= last) split = last - 1
  // The split becomes a shared G1 joint. Pixel data is noisy, so take its
  // tangent from the principal axis of the points within ~2.5px, and snap the
  // joint toward that axis (d is a private working copy; errors are measured
  // against the untouched original `o`).
  const back = sideTangent(d, split, -1, first, last, 2)
  const fwd = sideTangent(d, split, 1, first, last, 2)
  let tc = norm(back[0] - fwd[0], back[1] - fwd[1])
  if (tc[0] === 0 && tc[1] === 0) tc = back
  localAxis(d, split, first, last, 2.5, tc, 0.5 * Math.sqrt(tol2))
  fitRange(d, o, first, split, t1, tc, tol2, out, depth + 1)
  fitRange(d, o, split, last, [-tc[0], -tc[1]], t2, tol2, out, depth + 1)
}

/**
 * Fit `pts[first..last]` (open, ends fixed) with G1 piecewise cubics.
 * Missing end tangents are estimated from the first/last ~4px of data.
 */
export function fitCubics(
  pts: ArrayLike<number>,
  tolerance = 0.7,
  startTangent?: [number, number] | null,
  endTan?: [number, number] | null,
): Cubic[] {
  const n = pts.length >> 1
  const d = Float64Array.from(pts)
  const out: Cubic[] = []
  if (n < 2) return out
  let t1 = startTangent ?? endTangent(d, 0, 1, 0, n - 1, 4)
  let t2 = endTan ?? endTangent(d, n - 1, -1, 0, n - 1, 4)
  if (t1[0] === 0 && t1[1] === 0) t1 = norm(d[2] - d[0], d[3] - d[1])
  if (t2[0] === 0 && t2[1] === 0) t2 = norm(d[2 * n - 4] - d[2 * n - 2], d[2 * n - 3] - d[2 * n - 1])
  fitRange(d, Float64Array.from(d), 0, n - 1, t1, t2, tolerance * tolerance, out, 0)
  return out
}

/** Flatten cubics to points at ~`step` px; endpoints copied exactly. */
export function sampleCubics(cubics: Cubic[], step: number): number[] {
  const out: number[] = []
  const p = [0, 0]
  for (let c = 0; c < cubics.length; c++) {
    const b = cubics[c]
    if (c === 0) out.push(b[0], b[1])
    // Control polygon length bounds the arc length from above.
    const poly =
      Math.hypot(b[2] - b[0], b[3] - b[1]) +
      Math.hypot(b[4] - b[2], b[5] - b[3]) +
      Math.hypot(b[6] - b[4], b[7] - b[5])
    const chord = Math.hypot(b[6] - b[0], b[7] - b[1])
    const len = (poly + chord) / 2
    const k = Math.max(1, Math.ceil(len / step))
    for (let i = 1; i < k; i++) {
      bez(b, i / k, p)
      out.push(p[0], p[1])
    }
    out.push(b[6], b[7])
  }
  return out
}

/**
 * Fit a chain with corner splitting and return the flattened polyline. Open
 * chains keep both endpoints bit-exact. Closed chains (last point duplicates
 * first) start at their first corner when they have one (else at the input
 * anchor) and that start point is exact. Corners stay exact vertices.
 */
export function fitChain(pts: Float32Array, options: FitOptions = {}): Float32Array {
  const n = pts.length >> 1
  if (n < 3) return new Float32Array(pts)
  const tol = options.tolerance ?? 0.7
  const step = options.step ?? 0.75
  const closed = options.closed ?? false
  const span = options.cornerSpan ?? 3
  const corners = findCorners(pts, closed, span, options.cornerAngle ?? 50)

  const m = closed ? n - 1 : n
  // Closed chains with corners are rotated to start at the first corner, so
  // every segment runs corner to corner.
  let order: number[]
  if (closed) {
    const r = corners.length > 0 ? corners[0] : 0
    order = []
    for (let j = 0; j <= m; j++) order.push((r + j) % m)
  } else {
    order = []
    for (let j = 0; j < n; j++) order.push(j)
  }
  const rotated = new Float64Array(order.length * 2)
  for (let j = 0; j < order.length; j++) {
    rotated[2 * j] = pts[2 * order[j]]
    rotated[2 * j + 1] = pts[2 * order[j] + 1]
  }
  const r0 = order[0]
  const breaks = new Set<number>([0, order.length - 1])
  for (const c of corners) {
    const j = closed ? (((c - r0) % m) + m) % m : c
    if (j > 0 && j < order.length - 1) breaks.add(j)
  }
  const brk = [...breaks].sort((a, b) => a - b)

  // Closed without corners: the anchor is a smooth point; share its tangent.
  let startT = options.startTangent ?? null
  let endT = options.endTangent ?? null
  if (closed && corners.length === 0 && !startT && !endT) {
    const last = order.length - 1
    const fwd = sideTangent(rotated, 0, 1, 0, last, 2)
    const back = sideTangent(rotated, last, -1, 0, last, 2)
    const t = norm(fwd[0] - back[0], fwd[1] - back[1])
    if (t[0] !== 0 || t[1] !== 0) {
      startT = t
      endT = [-t[0], -t[1]]
    }
  }

  const out: number[] = []
  for (let s = 0; s + 1 < brk.length; s++) {
    const a = brk[s]
    const b = brk[s + 1]
    const sub = rotated.subarray(2 * a, 2 * b + 2)
    const cubics = fitCubics(
      sub,
      tol,
      s === 0 ? startT : null,
      s + 2 === brk.length ? endT : null,
    )
    const flat = sampleCubics(cubics, step)
    const from = s === 0 ? 0 : 2
    for (let i = from; i < flat.length; i++) out.push(flat[i])
  }

  const res = new Float32Array(out)
  // Exact endpoints (identical floats to the input).
  res[0] = rotated[0]
  res[1] = rotated[1]
  res[res.length - 2] = rotated[rotated.length - 2]
  res[res.length - 1] = rotated[rotated.length - 1]
  return res
}
