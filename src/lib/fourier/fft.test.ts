import { describe, expect, it } from 'vitest'
import { fft, ifft, isPowerOfTwo } from './fft'

/** Deterministic PRNG (mulberry32) so tests are 100% reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Direct O(N^2) DFT for reference verification. */
function directDft(re: Float64Array, im: Float64Array): { re: Float64Array; im: Float64Array } {
  const n = re.length
  const outRe = new Float64Array(n)
  const outIm = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    let sr = 0
    let si = 0
    for (let j = 0; j < n; j++) {
      const angle = (-2 * Math.PI * k * j) / n
      const c = Math.cos(angle)
      const s = Math.sin(angle)
      sr += re[j] * c - im[j] * s
      si += re[j] * s + im[j] * c
    }
    outRe[k] = sr
    outIm[k] = si
  }
  return { re: outRe, im: outIm }
}

describe('fft', () => {
  it('validates power-of-two helper and rejects invalid sizes', () => {
    expect(isPowerOfTwo(1)).toBe(true)
    expect(isPowerOfTwo(2)).toBe(true)
    expect(isPowerOfTwo(262144)).toBe(true)
    expect(isPowerOfTwo(0)).toBe(false)
    expect(isPowerOfTwo(-4)).toBe(false)
    expect(isPowerOfTwo(3)).toBe(false)
    expect(isPowerOfTwo(100)).toBe(false)
    expect(isPowerOfTwo(1.5)).toBe(false)

    expect(() => fft(new Float64Array(3), new Float64Array(3))).toThrow(RangeError)
    expect(() => fft(new Float64Array(4), new Float64Array(8))).toThrow(RangeError)
    expect(() => ifft(new Float64Array(0), new Float64Array(0))).toThrow(RangeError)
  })

  it('matches direct DFT summation for n = 1, 2, 4, 8, 64', () => {
    const rand = mulberry32(42)
    for (const n of [1, 2, 4, 8, 64]) {
      const srcRe = new Float64Array(n)
      const srcIm = new Float64Array(n)
      for (let i = 0; i < n; i++) {
        srcRe[i] = rand() * 2 - 1
        srcIm[i] = rand() * 2 - 1
      }

      const expected = directDft(srcRe, srcIm)
      const re = new Float64Array(srcRe)
      const im = new Float64Array(srcIm)
      fft(re, im)

      let maxErr = 0
      for (let i = 0; i < n; i++) {
        maxErr = Math.max(maxErr, Math.abs(re[i] - expected.re[i]), Math.abs(im[i] - expected.im[i]))
      }
      expect(maxErr).toBeLessThan(1e-11)
    }
  })

  it('roundtrips fft -> ifft and satisfies Parseval theorem', () => {
    const rand = mulberry32(1337)
    for (const n of [1, 2, 4, 16, 64, 1024]) {
      const srcRe = new Float64Array(n)
      const srcIm = new Float64Array(n)
      let timeEnergy = 0
      for (let i = 0; i < n; i++) {
        srcRe[i] = rand() * 2 - 1
        srcIm[i] = rand() * 2 - 1
        timeEnergy += srcRe[i] * srcRe[i] + srcIm[i] * srcIm[i]
      }

      const re = new Float64Array(srcRe)
      const im = new Float64Array(srcIm)
      fft(re, im)

      let freqEnergy = 0
      for (let i = 0; i < n; i++) {
        freqEnergy += re[i] * re[i] + im[i] * im[i]
      }
      expect(Math.abs(freqEnergy / n - timeEnergy)).toBeLessThan(1e-9)

      ifft(re, im)
      let maxErr = 0
      for (let i = 0; i < n; i++) {
        maxErr = Math.max(maxErr, Math.abs(re[i] - srcRe[i]), Math.abs(im[i] - srcIm[i]))
      }
      expect(maxErr).toBeLessThan(1e-12)
    }
  })
})
