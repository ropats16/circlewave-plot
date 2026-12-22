import type { Epicycle, PointPath, Spectrum } from '../types'
import { MAX_K } from '../types'
import { fft, fftTransform, ifft, isPowerOfTwo } from './fft'

export { fft, ifft }

const TWO_PI = Math.PI * 2
const MIN_AUTO_K = 8
/**
 * Tail RMS allowed in the final round of the auto schedule (normalized units).
 * 4e-5 is ~0.03px on a 1080px-wide export. The tail concentrates at corners and
 * as ripple beside them, so 10x that already shows as rounded corners and wavy
 * straight lines. Checked on 8 traces (815 to 21,875 harmonics): the final curve
 * is within 0.1px of the traced path for 99% of points, 0.7px at the worst corner.
 */
const DEFAULT_HARMONICS_TOLERANCE = 4e-5

/**
 * Compute the real Fourier spectrum of a closed 2D path.
 *
 * Packs z[j] = x[j] + i*y[j] into a single complex radix-2 FFT of length n,
 * then separates X and Y via conjugate symmetry:
 *   X[k] = (Z[k] + conj(Z[n - k])) / 2
 *   Y[k] = (Z[k] - conj(Z[n - k])) / (2i)
 * Normalization matches `Spectrum` in `src/lib/types.ts`:
 *   ax[0] = X[0] / n,  ax[k] = 2 Re(X[k]) / n,  bx[k] = -2 Im(X[k]) / n
 *   ay[0] = Y[0] / n,  ay[k] = 2 Re(Y[k]) / n,  by[k] = -2 Im(Y[k]) / n
 *   bx[0] = by[0] = 0, maxK = n / 2 - 1.
 */
export function analyze(path: PointPath): Spectrum {
  const { xy, n } = path
  if (!isPowerOfTwo(n) || n < 2) {
    throw new RangeError(`analyze: path.n must be a power of 2 >= 2, got ${n}`)
  }
  if (xy.length < 2 * n) {
    throw new RangeError(`analyze: path.xy length (${xy.length}) is smaller than 2 * n (${2 * n})`)
  }

  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    re[i] = xy[2 * i]
    im[i] = xy[2 * i + 1]
  }

  fftTransform(re, im, false)

  const maxK = n / 2 - 1
  const len = maxK + 1
  const ax = new Float64Array(len)
  const bx = new Float64Array(len)
  const ay = new Float64Array(len)
  const by = new Float64Array(len)

  const invN = 1 / n
  ax[0] = re[0] * invN
  ay[0] = im[0] * invN

  for (let k = 1; k <= maxK; k++) {
    const rk = re[k]
    const ik = im[k]
    const rc = re[n - k]
    const ic = im[n - k]

    ax[k] = (rk + rc) * invN
    bx[k] = (ic - ik) * invN
    ay[k] = (ik + ic) * invN
    by[k] = (rk - rc) * invN
  }

  return { n, maxK, ax, bx, ay, by }
}

/**
 * Truncated reconstruction using harmonics 0..min(k, s.maxK), sampled at
 * `outSamples` (must be a power of 2).
 *
 * Packs both axes into one unscaled inverse FFT of size `outSamples`:
 * - Fast path (`outSamples > 2 * kEff`): places each harmonic k directly into
 *   bins `k` and `outSamples - k` with no collisions, then runs one IFFT of
 *   size `outSamples`. Complexity: O(outSamples log outSamples).
 * - Folded path (`outSamples <= 2 * kEff`): aliases each harmonic modulo
 *   `outSamples` into bins `k & (outSamples - 1)` and `(-k) & (outSamples - 1)`,
 *   which is algebraically identical to an IFFT at size `s.n` followed by
 *   decimation by `s.n / outSamples`, while running in O(kEff + outSamples log outSamples)
 *   time and O(outSamples) memory.
 */
export function reconstruct(s: Spectrum, k: number, outSamples: number): PointPath {
  if (!isPowerOfTwo(outSamples)) {
    throw new RangeError(`reconstruct: outSamples must be a positive power of 2, got ${outSamples}`)
  }

  const kEff = Math.min(Math.max(0, Math.floor(k)), s.maxK)
  const xy = new Float32Array(outSamples * 2)

  const { ax, bx, ay, by } = s

  if (kEff === 0) {
    const x0 = ax[0]
    const y0 = ay[0]
    for (let i = 0; i < outSamples; i++) {
      xy[2 * i] = x0
      xy[2 * i + 1] = y0
    }
    return { xy, n: outSamples }
  }

  const re = new Float64Array(outSamples)
  const im = new Float64Array(outSamples)

  re[0] = ax[0]
  im[0] = ay[0]

  if (outSamples > 2 * kEff) {
    // Fast path: no bin collisions; direct writes into size-outSamples spectrum.
    for (let h = 1; h <= kEff; h++) {
      const axh = ax[h]
      const bxh = bx[h]
      const ayh = ay[h]
      const byh = by[h]

      re[h] = 0.5 * (axh + byh)
      im[h] = 0.5 * (ayh - bxh)
      const c = outSamples - h
      re[c] = 0.5 * (axh - byh)
      im[c] = 0.5 * (ayh + bxh)
    }
  } else {
    // Folded path: periodic aliasing mod outSamples == exact decimation from size s.n.
    const mask = outSamples - 1
    for (let h = 1; h <= kEff; h++) {
      const axh = ax[h]
      const bxh = bx[h]
      const ayh = ay[h]
      const byh = by[h]

      const r = h & mask
      const c = (outSamples - r) & mask
      re[r] += 0.5 * (axh + byh)
      im[r] += 0.5 * (ayh - bxh)
      re[c] += 0.5 * (axh - byh)
      im[c] += 0.5 * (ayh + bxh)
    }
  }

  fftTransform(re, im, true)

  for (let i = 0; i < outSamples; i++) {
    xy[2 * i] = re[i]
    xy[2 * i + 1] = im[i]
  }

  return { xy, n: outSamples }
}

/**
 * Arms for drawing, k ascending, k = 1..min(k, maxArms, s.maxK).
 * Convention: a cos(theta) + b sin(theta) = r cos(theta + phase),
 * with theta = 2*pi*k*t, r = hypot(a, b), phase = -atan2(b, a).
 */
export function epicycles(s: Spectrum, axis: 'x' | 'y', k: number, maxArms: number): Epicycle[] {
  const count = Math.min(Math.max(0, Math.floor(k)), Math.max(0, Math.floor(maxArms)), s.maxK)
  const a = axis === 'x' ? s.ax : s.ay
  const b = axis === 'x' ? s.bx : s.by
  const arms: Epicycle[] = new Array(count)

  for (let h = 1; h <= count; h++) {
    const ah = a[h]
    const bh = b[h]
    const rawPhase = -Math.atan2(bh, ah)
    arms[h - 1] = {
      k: h,
      r: Math.hypot(ah, bh),
      phase: rawPhase === 0 ? 0 : rawPhase,
    }
  }

  return arms
}

/**
 * Direct Fourier series evaluation for one axis at normalized time t in [0, 1):
 *   a[0] + sum_{h=1..min(k, s.maxK)} (a[h] cos(2*pi*h*t) + b[h] sin(2*pi*h*t)).
 *
 * Complexity: O(min(k, s.maxK)). Intended for tests, residual verification, and
 * small partial sums (such as the drawn epicycle chain of length <= maxArms).
 */
export function evalAt(s: Spectrum, axis: 'x' | 'y', k: number, t: number): number {
  const kEff = Math.min(Math.max(0, Math.floor(k)), s.maxK)
  const a = axis === 'x' ? s.ax : s.ay
  const b = axis === 'x' ? s.bx : s.by

  let sum = a[0]
  const omega = TWO_PI * t
  for (let h = 1; h <= kEff; h++) {
    const theta = omega * h
    sum += a[h] * Math.cos(theta) + b[h] * Math.sin(theta)
  }
  return sum
}

/**
 * Sample one axis of a closed periodic PointPath at normalized time t (wraps
 * into [0, 1)) using periodic linear interpolation between adjacent samples.
 *
 * Complexity: O(1).
 */
export function samplePathAt(path: PointPath, axis: 'x' | 'y', t: number): number {
  const { xy, n } = path
  if (n <= 0) return 0
  const u = ((t % 1) + 1) % 1
  const pos = u * n
  const idx = Math.floor(pos)
  const i0 = idx % n
  const frac = pos - idx
  const offset = axis === 'x' ? 0 : 1
  const v0 = xy[2 * i0 + offset]
  if (frac === 0) return v0
  const i1 = (i0 + 1) % n
  const v1 = xy[2 * i1 + offset]
  return v0 + (v1 - v0) * frac
}

/**
 * Value of the residual harmonics `(maxArms, min(k, s.maxK)]` at time `t` for
 * one axis, used by the renderer for the faint residual arm connecting the end
 * of the drawn epicycle chain to the pen.
 *
 * Complexity:
 * - When `reconstructed` (the cached `reconstruct(s, k, outSamples)` path for
 *   the current round) is passed: **O(min(k, maxArms)) = O(1) w.r.t. k and n**
 *   per frame. Computes `samplePathAt(reconstructed, axis, t) - evalAt(s, axis, m, t)`,
 *   which both avoids summing up to 65,536 harmonics per frame and guarantees
 *   the residual arm lands identically on the rendered pen position.
 * - When `reconstructed` is omitted: falls back to direct summation of
 *   harmonics `(maxArms, min(k, s.maxK)]` in O(max(0, min(k, s.maxK) - maxArms)).
 * - Whenever `k <= maxArms` (or `maxArms >= s.maxK`), returns 0 in O(1).
 */
export function residualAt(
  s: Spectrum,
  axis: 'x' | 'y',
  k: number,
  maxArms: number,
  t: number,
  reconstructed?: PointPath,
): number {
  const kEff = Math.min(Math.max(0, Math.floor(k)), s.maxK)
  const drawn = Math.min(kEff, Math.max(0, Math.floor(maxArms)))
  if (kEff <= drawn) return 0

  if (reconstructed !== undefined) {
    return samplePathAt(reconstructed, axis, t) - evalAt(s, axis, drawn, t)
  }

  const a = axis === 'x' ? s.ax : s.ay
  const b = axis === 'x' ? s.bx : s.by
  let sum = 0
  const omega = TWO_PI * t
  for (let h = drawn + 1; h <= kEff; h++) {
    const theta = omega * h
    sum += a[h] * Math.cos(theta) + b[h] * Math.sin(theta)
  }
  return sum
}

/**
 * RMS distance (normalized units) between the path and its truncation to
 * harmonics 0..K, for every K = 0..maxK. Non-increasing. O(maxK).
 */
export function errorCurve(s: Spectrum): Float64Array {
  const { ax, bx, ay, by } = s
  const maxK = Math.max(0, Math.min(s.maxK, ax.length - 1, bx.length - 1, ay.length - 1, by.length - 1))
  const curve = new Float64Array(maxK + 1)
  let tailSq = 0
  for (let h = maxK; h >= 1; h--) {
    tailSq += 0.5 * (ax[h] * ax[h] + bx[h] * bx[h] + ay[h] * ay[h] + by[h] * by[h])
    curve[h - 1] = Math.sqrt(tailSq)
  }
  return curve
}

/**
 * Smallest harmonic count whose RMS error (see `errorCurve`) is <= `tolerance`
 * (normalized path units), clamped to [8, MAX_K].
 */
export function harmonicsNeeded(
  s: Spectrum,
  tolerance = DEFAULT_HARMONICS_TOLERANCE,
  curve = errorCurve(s),
): number {
  const tol = Number.isNaN(tolerance) ? DEFAULT_HARMONICS_TOLERANCE : Math.max(0, tolerance)
  const found = curve.findIndex((e) => e <= tol)
  return Math.min(MAX_K, Math.max(MIN_AUTO_K, found))
}
