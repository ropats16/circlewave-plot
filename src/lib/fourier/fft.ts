/**
 * Iterative in-place radix-2 Cooley-Tukey complex FFT on Float64Arrays,
 * with per-size cached bit-reversal and stage-packed twiddle tables.
 */

interface FftPlan {
  n: number
  bitrev: Uint32Array
  /** Stage-packed cos(pi * j / half) at index (half + j), 0 <= j < half. */
  cos: Float64Array
  /** Stage-packed sin(pi * j / half) at index (half + j), 0 <= j < half. */
  sin: Float64Array
}

const planCache = new Map<number, FftPlan>()

/** Returns true iff n is a positive integer power of two (up to 2^30). */
export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 0x40000000 && (n & (n - 1)) === 0
}

function getPlan(n: number): FftPlan {
  let plan = planCache.get(n)
  if (plan !== undefined) return plan

  const bitrev = new Uint32Array(n)
  const bits = Math.round(Math.log2(n))
  for (let i = 1; i < n; i++) {
    bitrev[i] = (bitrev[i >> 1] >> 1) | ((i & 1) << (bits - 1))
  }

  const cos = new Float64Array(n)
  const sin = new Float64Array(n)
  for (let half = 1; half < n; half <<= 1) {
    const step = Math.PI / half
    for (let j = 0; j < half; j++) {
      const angle = step * j
      cos[half + j] = Math.cos(angle)
      sin[half + j] = Math.sin(angle)
    }
  }

  plan = { n, bitrev, cos, sin }
  planCache.set(n, plan)
  return plan
}

function assertValidFftBuffers(re: Float64Array, im: Float64Array): number {
  const n = re.length
  if (im.length !== n) {
    throw new RangeError(`FFT buffer length mismatch: re=${n}, im=${im.length}`)
  }
  if (!isPowerOfTwo(n)) {
    throw new RangeError(`FFT size must be a positive power of 2, got ${n}`)
  }
  return n
}

/**
 * Unscaled in-place radix-2 complex FFT.
 * - inverse = false: X[k] = sum_{j=0}^{n-1} x[j] * exp(-2*pi*i*k*j/n)
 * - inverse = true:  x[j] = sum_{k=0}^{n-1} X[k] * exp(+2*pi*i*k*j/n)  (unscaled)
 */
export function fftTransform(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = assertValidFftBuffers(re, im)
  if (n <= 1) return

  const { bitrev, cos, sin } = getPlan(n)

  // Bit-reversal permutation
  for (let i = 0; i < n; i++) {
    const j = bitrev[i]
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }

  // Stage 1: len = 2, half = 1 (twiddle = 1 + 0i)
  for (let i = 0; i < n; i += 2) {
    const r0 = re[i]
    const i0 = im[i]
    const r1 = re[i + 1]
    const i1 = im[i + 1]
    re[i] = r0 + r1
    im[i] = i0 + i1
    re[i + 1] = r0 - r1
    im[i + 1] = i0 - i1
  }

  if (n === 2) return

  // Stage 2: len = 4, half = 2 (twiddles = 1 and +-i)
  if (!inverse) {
    for (let i = 0; i < n; i += 4) {
      // j = 0: twiddle = 1
      const r0 = re[i]
      const i0 = im[i]
      const r2 = re[i + 2]
      const i2 = im[i + 2]
      re[i] = r0 + r2
      im[i] = i0 + i2
      re[i + 2] = r0 - r2
      im[i + 2] = i0 - i2

      // j = 1: twiddle = -i -> (-i)*(r3 + i*i3) = i3 - i*r3
      const r1 = re[i + 1]
      const i1 = im[i + 1]
      const r3 = re[i + 3]
      const i3 = im[i + 3]
      re[i + 1] = r1 + i3
      im[i + 1] = i1 - r3
      re[i + 3] = r1 - i3
      im[i + 3] = i1 + r3
    }
  } else {
    for (let i = 0; i < n; i += 4) {
      // j = 0: twiddle = 1
      const r0 = re[i]
      const i0 = im[i]
      const r2 = re[i + 2]
      const i2 = im[i + 2]
      re[i] = r0 + r2
      im[i] = i0 + i2
      re[i + 2] = r0 - r2
      im[i + 2] = i0 - i2

      // j = 1: twiddle = +i -> (+i)*(r3 + i*i3) = -i3 + i*r3
      const r1 = re[i + 1]
      const i1 = im[i + 1]
      const r3 = re[i + 3]
      const i3 = im[i + 3]
      re[i + 1] = r1 - i3
      im[i + 1] = i1 + r3
      re[i + 3] = r1 + i3
      im[i + 3] = i1 - r3
    }
  }

  // Remaining stages: len = 8, 16, ..., n
  if (!inverse) {
    for (let half = 4; half < n; half <<= 1) {
      const len = half << 1
      for (let i = 0; i < n; i += len) {
        let p = i
        let q = i + half
        for (let j = 0; j < half; j++, p++, q++) {
          const wr = cos[half + j]
          const wi = sin[half + j]
          const vr = re[q]
          const vi = im[q]
          // W = wr - i*wi
          const tr = wr * vr + wi * vi
          const ti = wr * vi - wi * vr
          const ur = re[p]
          const ui = im[p]
          re[p] = ur + tr
          im[p] = ui + ti
          re[q] = ur - tr
          im[q] = ui - ti
        }
      }
    }
  } else {
    for (let half = 4; half < n; half <<= 1) {
      const len = half << 1
      for (let i = 0; i < n; i += len) {
        let p = i
        let q = i + half
        for (let j = 0; j < half; j++, p++, q++) {
          const wr = cos[half + j]
          const wi = sin[half + j]
          const vr = re[q]
          const vi = im[q]
          // W = wr + i*wi
          const tr = wr * vr - wi * vi
          const ti = wr * vi + wi * vr
          const ur = re[p]
          const ui = im[p]
          re[p] = ur + tr
          im[p] = ui + ti
          re[q] = ur - tr
          im[q] = ui - ti
        }
      }
    }
  }
}

/** In-place forward radix-2 complex FFT: X[k] = sum_j x[j] exp(-2*pi*i*k*j/n). */
export function fft(re: Float64Array, im: Float64Array): void {
  fftTransform(re, im, false)
}

/** In-place inverse radix-2 complex FFT: x[j] = (1/n) sum_k X[k] exp(+2*pi*i*k*j/n). */
export function ifft(re: Float64Array, im: Float64Array): void {
  fftTransform(re, im, true)
  const n = re.length
  if (n > 1) {
    const invN = 1 / n
    for (let i = 0; i < n; i++) {
      re[i] *= invN
      im[i] *= invN
    }
  }
}
