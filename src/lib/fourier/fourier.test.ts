import { describe, expect, it } from 'vitest'
import { circlePath, fixturePath } from '../fixtures'
import { MAX_K, type PointPath, type Spectrum } from '../types'
import { analyze, epicycles, errorCurve, evalAt, harmonicsNeeded, reconstruct, residualAt, samplePathAt } from './index'

const KS = [1, 3, 8, 20, 50, 128, 320, 1024, 4096, 16384, 65536]

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function rmsError(a: PointPath, b: PointPath): number {
  expect(a.n).toBe(b.n)
  let sumSq = 0
  for (let i = 0; i < a.n; i++) {
    const dx = a.xy[2 * i] - b.xy[2 * i]
    const dy = a.xy[2 * i + 1] - b.xy[2 * i + 1]
    sumSq += dx * dx + dy * dy
  }
  return Math.sqrt(sumSq / a.n)
}

function maxAbsError(a: PointPath, b: PointPath): number {
  expect(a.n).toBe(b.n)
  let maxErr = 0
  for (let i = 0; i < a.n * 2; i++) {
    maxErr = Math.max(maxErr, Math.abs(a.xy[i] - b.xy[i]))
  }
  return maxErr
}

describe('fourier engine', () => {
  it('analyzes circle r = 0.4 accurately', () => {
    const path = circlePath(1024)
    const s = analyze(path)

    expect(s.n).toBe(1024)
    expect(s.maxK).toBe(511)
    expect(s.ax.length).toBe(512)
    expect(s.bx[0]).toBe(0)
    expect(s.by[0]).toBe(0)

    expect(s.ax[1]).toBeCloseTo(0.4, 6)
    expect(s.by[1]).toBeCloseTo(0.4, 6)
    expect(Math.abs(s.bx[1])).toBeLessThan(1e-6)
    expect(Math.abs(s.ay[1])).toBeLessThan(1e-6)
    expect(Math.abs(s.ax[0])).toBeLessThan(1e-6)
    expect(Math.abs(s.ay[0])).toBeLessThan(1e-6)

    for (let k = 2; k <= s.maxK; k++) {
      expect(Math.abs(s.ax[k])).toBeLessThan(1e-6)
      expect(Math.abs(s.bx[k])).toBeLessThan(1e-6)
      expect(Math.abs(s.ay[k])).toBeLessThan(1e-6)
      expect(Math.abs(s.by[k])).toBeLessThan(1e-6)
    }

    const xArms = epicycles(s, 'x', 8, 64)
    const yArms = epicycles(s, 'y', 8, 64)
    expect(xArms).toHaveLength(8)
    expect(xArms[0].k).toBe(1)
    expect(xArms[0].r).toBeCloseTo(0.4, 6)
    expect(xArms[0].phase).toBeCloseTo(0, 6)
    expect(yArms[0].k).toBe(1)
    expect(yArms[0].r).toBeCloseTo(0.4, 6)
    expect(yArms[0].phase).toBeCloseTo(-Math.PI / 2, 6)
  })

  it('analyzes ellipse and phase-shifted multi-harmonic analytic paths', () => {
    const n = 2048
    const xy = new Float32Array(n * 2)

    // x(t) = 0.05 + 0.35 cos(2*pi*t + 0.7) + 0.08 cos(2*pi*3*t - 1.2)
    // y(t) = -0.03 + 0.22 cos(2*pi*t - 0.9) + 0.06 cos(2*pi*5*t + 2.1)
    const x0 = 0.05
    const y0 = -0.03
    const rx1 = 0.35
    const px1 = 0.7
    const rx3 = 0.08
    const px3 = -1.2
    const ry1 = 0.22
    const py1 = -0.9
    const ry5 = 0.06
    const py5 = 2.1

    for (let i = 0; i < n; i++) {
      const t = i / n
      const w = 2 * Math.PI * t
      xy[2 * i] = x0 + rx1 * Math.cos(w + px1) + rx3 * Math.cos(3 * w + px3)
      xy[2 * i + 1] = y0 + ry1 * Math.cos(w + py1) + ry5 * Math.cos(5 * w + py5)
    }

    const s = analyze({ xy, n })

    // r cos(theta + phi) = (r cos phi) cos theta + (-r sin phi) sin theta
    expect(s.ax[0]).toBeCloseTo(x0, 6)
    expect(s.ay[0]).toBeCloseTo(y0, 6)

    expect(s.ax[1]).toBeCloseTo(rx1 * Math.cos(px1), 6)
    expect(s.bx[1]).toBeCloseTo(-rx1 * Math.sin(px1), 6)
    expect(s.ax[3]).toBeCloseTo(rx3 * Math.cos(px3), 6)
    expect(s.bx[3]).toBeCloseTo(-rx3 * Math.sin(px3), 6)

    expect(s.ay[1]).toBeCloseTo(ry1 * Math.cos(py1), 6)
    expect(s.by[1]).toBeCloseTo(-ry1 * Math.sin(py1), 6)
    expect(s.ay[5]).toBeCloseTo(ry5 * Math.cos(py5), 6)
    expect(s.by[5]).toBeCloseTo(-ry5 * Math.sin(py5), 6)

    // Verify epicycle amplitude & phase convention: a cos(theta) + b sin(theta) = r cos(theta + phase)
    const xArms = epicycles(s, 'x', 5, 64)
    const yArms = epicycles(s, 'y', 5, 64)
    expect(xArms.map((a) => a.k)).toEqual([1, 2, 3, 4, 5])
    expect(xArms[0].r).toBeCloseTo(rx1, 6)
    expect(xArms[0].phase).toBeCloseTo(px1, 6)
    expect(xArms[2].r).toBeCloseTo(rx3, 6)
    expect(xArms[2].phase).toBeCloseTo(px3, 6)
    expect(yArms[0].r).toBeCloseTo(ry1, 6)
    expect(yArms[0].phase).toBeCloseTo(py1, 6)
    expect(yArms[4].r).toBeCloseTo(ry5, 6)
    expect(yArms[4].phase).toBeCloseTo(py5, 6)

    // Sum of DC + epicycles matches evalAt and analytic formula at arbitrary t
    for (const t of [0, 0.13, 0.37, 0.89]) {
      let sumX = s.ax[0]
      for (const arm of xArms) sumX += arm.r * Math.cos(2 * Math.PI * arm.k * t + arm.phase)
      let sumY = s.ay[0]
      for (const arm of yArms) sumY += arm.r * Math.cos(2 * Math.PI * arm.k * t + arm.phase)

      expect(sumX).toBeCloseTo(evalAt(s, 'x', 5, t), 10)
      expect(sumY).toBeCloseTo(evalAt(s, 'y', 5, t), 10)
    }
  })

  it('roundtrips random path via reconstruct(s, maxK, n) within 1e-4', () => {
    const rand = mulberry32(2026)
    const n = 4096
    const xy = new Float32Array(n * 2)

    // Build a random closed path with random samples, projecting out only the
    // unrepresented Nyquist bin (-1)^i so all frequencies 0..maxK are random.
    let nyqX = 0
    let nyqY = 0
    for (let i = 0; i < n; i++) {
      const x = (rand() - 0.5) * 0.8
      const y = (rand() - 0.5) * 0.8
      xy[2 * i] = x
      xy[2 * i + 1] = y
      const sign = i % 2 === 0 ? 1 : -1
      nyqX += sign * x
      nyqY += sign * y
    }
    nyqX /= n
    nyqY /= n
    for (let i = 0; i < n; i++) {
      const sign = i % 2 === 0 ? 1 : -1
      xy[2 * i] -= sign * nyqX
      xy[2 * i + 1] -= sign * nyqY
    }

    const path: PointPath = { xy, n }
    const s = analyze(path)
    const rec = reconstruct(s, s.maxK, n)

    expect(maxAbsError(rec, path)).toBeLessThan(1e-4)
    expect(rmsError(rec, path)).toBeLessThan(1e-5)
  })

  it('reconstruct fast path, folded path (outSamples <= 2k), upsampling, and k=0 match evalAt', () => {
    const path = fixturePath(2048)
    const s = analyze(path)

    // k = 0: constant DC
    const dc = reconstruct(s, 0, 16)
    for (let i = 0; i < dc.n; i++) {
      expect(dc.xy[2 * i]).toBeCloseTo(s.ax[0], 5)
      expect(dc.xy[2 * i + 1]).toBeCloseTo(s.ay[0], 5)
    }

    // Fast path: outSamples (256) > 2 * k (64)
    const fast = reconstruct(s, 32, 256)
    for (let i = 0; i < fast.n; i += 17) {
      const t = i / fast.n
      expect(fast.xy[2 * i]).toBeCloseTo(evalAt(s, 'x', 32, t), 5)
      expect(fast.xy[2 * i + 1]).toBeCloseTo(evalAt(s, 'y', 32, t), 5)
    }

    // Folded path: outSamples (128) <= 2 * k (600) — must equal decimated full-size reconstruct AND evalAt
    const kHigh = 300
    const folded = reconstruct(s, kHigh, 128)
    const full = reconstruct(s, kHigh, s.n)
    const stride = s.n / folded.n
    for (let i = 0; i < folded.n; i++) {
      expect(folded.xy[2 * i]).toBeCloseTo(full.xy[2 * i * stride], 5)
      expect(folded.xy[2 * i + 1]).toBeCloseTo(full.xy[2 * i * stride + 1], 5)
    }
    for (let i = 0; i < folded.n; i += 19) {
      const t = i / folded.n
      expect(folded.xy[2 * i]).toBeCloseTo(evalAt(s, 'x', kHigh, t), 5)
      expect(folded.xy[2 * i + 1]).toBeCloseTo(evalAt(s, 'y', kHigh, t), 5)
    }

    // Edge outSamples = 1 and 2, plus upsampling outSamples > s.n
    const single = reconstruct(s, kHigh, 1)
    expect(single.xy[0]).toBeCloseTo(evalAt(s, 'x', kHigh, 0), 5)
    expect(single.xy[1]).toBeCloseTo(evalAt(s, 'y', kHigh, 0), 5)

    const pair = reconstruct(s, kHigh, 2)
    expect(pair.xy[2]).toBeCloseTo(evalAt(s, 'x', kHigh, 0.5), 5)
    expect(pair.xy[3]).toBeCloseTo(evalAt(s, 'y', kHigh, 0.5), 5)

    const upsampled = reconstruct(s, 50, 4096)
    expect(upsampled.n).toBe(4096)
    expect(upsampled.xy[2 * 1337]).toBeCloseTo(evalAt(s, 'x', 50, 1337 / 4096), 5)
    expect(upsampled.xy[2 * 1337 + 1]).toBeCloseTo(evalAt(s, 'y', 50, 1337 / 4096), 5)
  })

  it('residualAt matches harmonics (maxArms, k] both with and without reconstructed path', () => {
    const path = fixturePath(4096)
    const s = analyze(path)
    const k = 512
    const maxArms = 64
    const rec = reconstruct(s, k, 4096)

    // When k <= maxArms, residual is 0
    expect(residualAt(s, 'x', 32, 64, 0.25)).toBe(0)
    expect(residualAt(s, 'y', 64, 64, 0.25, rec)).toBe(0)

    // Exact on-grid t values: fast path (with rec) matches direct residual and evalAt difference
    for (const idx of [0, 123, 1024, 2999, 4095]) {
      const t = idx / rec.n
      for (const axis of ['x', 'y'] as const) {
        const direct = residualAt(s, axis, k, maxArms, t)
        const fast = residualAt(s, axis, k, maxArms, t, rec)
        const expected = evalAt(s, axis, k, t) - evalAt(s, axis, maxArms, t)

        expect(direct).toBeCloseTo(expected, 10)
        // rec is Float32, so ~1e-6 precision
        expect(Math.abs(fast - expected)).toBeLessThan(1e-5)

        // Drawn arms + residual lands identically on the sampled pen position
        const partial = evalAt(s, axis, maxArms, t)
        expect(partial + fast).toBeCloseTo(samplePathAt(rec, axis, t), 10)
      }
    }

    // Off-grid and wrapped t values
    for (const t of [-0.25, 0.123456, 1.0, 2.345]) {
      for (const axis of ['x', 'y'] as const) {
        const fast = residualAt(s, axis, k, maxArms, t, rec)
        const partial = evalAt(s, axis, maxArms, t)
        expect(partial + fast).toBeCloseTo(samplePathAt(rec, axis, t), 10)
      }
    }
  })

  it('RMS error is monotonically non-increasing over KS on fixturePath()', () => {
    const path = fixturePath()
    const s = analyze(path)

    let prevRms = Number.POSITIVE_INFINITY
    const errors: number[] = []
    for (const k of KS) {
      const rec = reconstruct(s, k, path.n)
      const err = rmsError(rec, path)
      errors.push(err)
      expect(err).toBeLessThanOrEqual(prevRms + 1e-7)
      prevRms = err
    }

    // Sanity check: first k=1 has noticeable error, last k=65536 is very close to original
    expect(errors[0]).toBeGreaterThan(0.05)
    expect(errors[errors.length - 1]).toBeLessThan(1e-4)
  })

  it('validates invalid arguments cleanly', () => {
    expect(() => analyze({ xy: new Float32Array(6), n: 3 })).toThrow(RangeError)
    expect(() => analyze({ xy: new Float32Array(2), n: 1 })).toThrow(RangeError)
    expect(() => analyze({ xy: new Float32Array(4), n: 4 })).toThrow(RangeError)

    const s = analyze(circlePath(64))
    expect(() => reconstruct(s, 4, 3)).toThrow(RangeError)
    expect(() => reconstruct(s, 4, 0)).toThrow(RangeError)
  })

  it('harmonicsNeeded returns small K on a circle, reasonable K on fixturePath(), and is monotonic in tolerance', () => {
    // Analytic circle: only k=1 has energy -> clamped at lower bound 8
    const circleSpec = analyze(circlePath(1024))
    expect(harmonicsNeeded(circleSpec)).toBe(8)
    expect(harmonicsNeeded(circleSpec, 1e-5)).toBeLessThanOrEqual(8)

    // fixturePath(): sharp rose curve converges below MAX_K
    const path = fixturePath(65536)
    const spec = analyze(path)
    const kDefault = harmonicsNeeded(spec)
    expect(kDefault).toBeGreaterThan(8)
    expect(kDefault).toBeLessThan(MAX_K)

    // Verify exact tail RMS boundary condition at kDefault
    const tailRmsAt = (s: Spectrum, k: number): number => {
      let sum = 0
      for (let h = k + 1; h <= s.maxK; h++) {
        sum += 0.5 * (s.ax[h] ** 2 + s.bx[h] ** 2 + s.ay[h] ** 2 + s.by[h] ** 2)
      }
      return Math.sqrt(sum)
    }
    expect(tailRmsAt(spec, kDefault)).toBeLessThanOrEqual(4e-5)
    expect(tailRmsAt(spec, kDefault - 1)).toBeGreaterThan(4e-5)

    // Monotonic non-increasing in tolerance (tighter tolerance => >= harmonics)
    const tolerances = [1e-1, 2e-2, 5e-3, 1e-3, 5e-4, 1e-4, 1e-5]
    let prevK = 0
    for (const tol of tolerances) {
      const k = harmonicsNeeded(spec, tol)
      expect(k).toBeGreaterThanOrEqual(prevK)
      expect(k).toBeGreaterThanOrEqual(8)
      expect(k).toBeLessThanOrEqual(MAX_K)
      prevK = k
    }

    // Synthetic single harmonic at k = 42 with RMS contribution 0.1 / sqrt(2)
    const len = 128
    const synth: Spectrum = {
      n: 256,
      maxK: len - 1,
      ax: new Float64Array(len),
      bx: new Float64Array(len),
      ay: new Float64Array(len),
      by: new Float64Array(len),
    }
    synth.ax[42] = 0.1
    expect(harmonicsNeeded(synth, 5e-4)).toBe(42)
    expect(harmonicsNeeded(synth, 0.1)).toBe(8)

    // Upper clamp at MAX_K when energy persists beyond MAX_K
    const noisyMaxK = MAX_K + 64
    const noisy: Spectrum = {
      n: (noisyMaxK + 1) * 2,
      maxK: noisyMaxK,
      ax: new Float64Array(noisyMaxK + 1),
      bx: new Float64Array(noisyMaxK + 1),
      ay: new Float64Array(noisyMaxK + 1),
      by: new Float64Array(noisyMaxK + 1),
    }
    noisy.ax[noisyMaxK] = 0.05
    expect(harmonicsNeeded(noisy, 5e-4)).toBe(MAX_K)
  })

  it('the default harmonic count keeps straight lines straight at export scale', () => {
    // Square, the hardest simple case: ripple beside every corner.
    const n = 65536
    const xy = new Float32Array(2 * n)
    for (let i = 0; i < n; i++) {
      const side = Math.floor((4 * i) / n)
      const t = (4 * i) / n - side - 0.5
      const [x, y] = [[t, -0.5], [0.5, t], [-t, 0.5], [-0.5, -t]][side]
      xy[2 * i] = x
      xy[2 * i + 1] = y
    }
    const spec = analyze({ xy, n })
    const out = reconstruct(spec, harmonicsNeeded(spec), n)
    let worst = 0
    for (let i = 0; i < n; i++) worst = Math.max(worst, Math.hypot(out.xy[2 * i] - xy[2 * i], out.xy[2 * i + 1] - xy[2 * i + 1]))
    expect(worst * 724).toBeLessThan(1) // px, drawing 724px wide in a 1080px export
  })

  const isCI = Boolean((globalThis as { process?: { env?: { CI?: string } } }).process?.env?.CI)

  it.skipIf(isCI)('meets performance targets for n = 262144, k = 65536', () => {
    const path = fixturePath(262144)

    // Warm up JIT + twiddle cache
    const warm = analyze(path)
    reconstruct(warm, 65536, 262144)
    reconstruct(warm, 65536, 4096)

    const t0 = performance.now()
    const s = analyze(path)
    const analyzeMs = performance.now() - t0

    const t1 = performance.now()
    const recFull = reconstruct(s, 65536, 262144)
    const reconstructFullMs = performance.now() - t1

    const t2 = performance.now()
    const recPreview = reconstruct(s, 65536, 4096)
    const reconstructFoldedMs = performance.now() - t2

    expect(recFull.n).toBe(262144)
    expect(recPreview.n).toBe(4096)
    expect(analyzeMs).toBeLessThan(300)
    expect(reconstructFullMs).toBeLessThan(150)
    expect(reconstructFoldedMs).toBeLessThan(150)
  })

  it('errorCurve is the RMS distance of each truncation, and harmonicsNeeded reads it', () => {
    const path = fixturePath(1024)
    const s = analyze(path)
    const curve = errorCurve(s)
    expect(curve).toHaveLength(s.maxK + 1)
    for (const k of [1, 8, 50, 300]) expect(curve[k]).toBeCloseTo(rmsError(reconstruct(s, k, 1024), path), 3)
    const need = harmonicsNeeded(s, 1e-3)
    expect(curve[need]).toBeLessThanOrEqual(1e-3)
    expect(curve[need - 1]).toBeGreaterThan(1e-3)
  })
})
