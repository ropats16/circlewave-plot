/** Small float-image filters used by the photo tracer. Pure, no DOM. */

/** Separable Gaussian blur with clamped edges. */
export function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(src.length)
  if (sigma <= 0 || src.length === 0) {
    out.set(src)
    return out
  }
  const r = Math.max(1, Math.ceil(sigma * 2.6))
  const k = new Float32Array(r + 1)
  let sum = 0
  for (let i = 0; i <= r; i++) {
    k[i] = Math.exp((-0.5 * i * i) / (sigma * sigma))
    sum += i ? 2 * k[i] : k[i]
  }
  for (let i = 0; i <= r; i++) k[i] /= sum

  // Rows, through a padded line so the inner loop needs no clamping.
  const tmp = new Float32Array(src.length)
  const line = new Float32Array(w + 2 * r)
  for (let y = 0; y < h; y++) {
    const row = y * w
    line.fill(src[row], 0, r)
    line.set(src.subarray(row, row + w), r)
    line.fill(src[row + w - 1], r + w)
    for (let x = 0; x < w; x++) {
      let s = k[0] * line[x + r]
      for (let i = 1; i <= r; i++) s += k[i] * (line[x + r - i] + line[x + r + i])
      tmp[row + x] = s
    }
  }
  // Columns, whole rows at a time (cache friendly).
  for (let y = 0; y < h; y++) {
    const row = y * w
    const k0 = k[0]
    for (let x = 0; x < w; x++) out[row + x] = k0 * tmp[row + x]
    for (let i = 1; i <= r; i++) {
      const a = Math.max(0, y - i) * w
      const b = Math.min(h - 1, y + i) * w
      const ki = k[i]
      for (let x = 0; x < w; x++) out[row + x] += ki * (tmp[a + x] + tmp[b + x])
    }
  }
  return out
}

/** Mean over a (2r+1)² window (clipped at the edges), any radius at the same cost. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array<ArrayBuffer> {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  for (let y = 0; y < h; y++) {
    const row = y * w
    let s = 0
    for (let x = 0; x < Math.min(r, w); x++) s += src[row + x]
    for (let x = 0; x < w; x++) {
      if (x + r < w) s += src[row + x + r]
      if (x - r - 1 >= 0) s -= src[row + x - r - 1]
      tmp[row + x] = s / (Math.min(w - 1, x + r) - Math.max(0, x - r) + 1)
    }
  }
  const col = new Float64Array(w)
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) col[x] += tmp[y * w + x]
  for (let y = 0; y < h; y++) {
    const add = y + r < h ? (y + r) * w : -1
    const sub = y - r - 1 >= 0 ? (y - r - 1) * w : -1
    const n = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1
    for (let x = 0; x < w; x++) {
      if (add >= 0) col[x] += tmp[add + x]
      if (sub >= 0) col[x] -= tmp[sub + x]
      out[y * w + x] = col[x] / n
    }
  }
  return out
}

/** Resize one interleaved byte channel to floats: area average down, bilinear up. */
export function resizeChannel(
  src: ArrayLike<number>,
  sw: number,
  sh: number,
  stride: number,
  offset: number,
  dw: number,
  dh: number,
): Float32Array<ArrayBuffer> {
  const axis = (s: number, d: number) => {
    const start = new Int32Array(d)
    const weights: Float32Array[] = []
    const f = s / d
    for (let i = 0; i < d; i++) {
      // A tent as wide as the larger of the two pixel sizes.
      const c = (i + 0.5) * f - 0.5
      const rad = Math.max(1, f)
      const a = Math.max(0, Math.ceil(c - rad))
      const b = Math.min(s - 1, Math.floor(c + rad))
      const wt = new Float32Array(b - a + 1)
      let t = 0
      for (let j = a; j <= b; j++) t += wt[j - a] = Math.max(1e-6, 1 - Math.abs(j - c) / rad)
      for (let j = 0; j < wt.length; j++) wt[j] /= t
      start[i] = a
      weights.push(wt)
    }
    return { start, weights }
  }
  const ax = axis(sw, dw)
  const ay = axis(sh, dh)
  const tmp = new Float32Array(dw * sh)
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const wt = ax.weights[x]
      let p = (y * sw + ax.start[x]) * stride + offset
      let s = 0
      for (let j = 0; j < wt.length; j++, p += stride) s += wt[j] * src[p]
      tmp[y * dw + x] = s
    }
  }
  const out = new Float32Array(dw * dh)
  for (let y = 0; y < dh; y++) {
    const wt = ay.weights[y]
    const row = y * dw
    for (let j = 0; j < wt.length; j++) {
      const r = (ay.start[y] + j) * dw
      const k = wt[j]
      for (let x = 0; x < dw; x++) out[row + x] += k * tmp[r + x]
    }
  }
  return out
}

/** Contrast-limited local histogram equalisation, in place, on 0..255 values. */
export function equalizeLocally(l: Float32Array, w: number, h: number, tiles: number, clip: number): void {
  const nx = Math.max(1, Math.min(tiles, Math.floor(w / 16)))
  const ny = Math.max(1, Math.min(tiles, Math.floor(h / 16)))
  const maps: Float32Array[] = []
  const hist = new Float32Array(256)
  for (let ty = 0; ty < ny; ty++) {
    for (let tx = 0; tx < nx; tx++) {
      hist.fill(0)
      const x1 = Math.floor(((tx + 1) * w) / nx)
      const y1 = Math.floor(((ty + 1) * h) / ny)
      let n = 0
      for (let y = Math.floor((ty * h) / ny); y < y1; y++) {
        for (let x = Math.floor((tx * w) / nx); x < x1; x++) {
          hist[Math.max(0, Math.min(255, l[y * w + x] | 0))]++
          n++
        }
      }
      const cap = Math.max(1, (clip * n) / 256)
      let extra = 0
      for (let i = 0; i < 256; i++) {
        if (hist[i] > cap) {
          extra += hist[i] - cap
          hist[i] = cap
        }
      }
      const map = new Float32Array(257)
      let acc = 0
      for (let i = 0; i < 256; i++) {
        map[i] = (acc * 255) / Math.max(1, n)
        acc += hist[i] + extra / 256
      }
      map[256] = 255
      maps.push(map)
    }
  }
  for (let y = 0; y < h; y++) {
    const gy = Math.max(0, Math.min(ny - 1, ((y + 0.5) * ny) / h - 0.5))
    const y0 = Math.floor(gy)
    const y1 = Math.min(ny - 1, y0 + 1)
    const fy = gy - y0
    for (let x = 0; x < w; x++) {
      const gx = Math.max(0, Math.min(nx - 1, ((x + 0.5) * nx) / w - 0.5))
      const x0 = Math.floor(gx)
      const x1 = Math.min(nx - 1, x0 + 1)
      const fx = gx - x0
      const v = Math.max(0, Math.min(255, l[y * w + x]))
      const i = v | 0
      const f = v - i
      const at = (m: Float32Array): number => m[i] + f * (m[i + 1] - m[i])
      l[y * w + x] =
        (at(maps[y0 * nx + x0]) * (1 - fx) + at(maps[y0 * nx + x1]) * fx) * (1 - fy) +
        (at(maps[y1 * nx + x0]) * (1 - fx) + at(maps[y1 * nx + x1]) * fx) * fy
    }
  }
}

/**
 * Edge-preserving smoothing of all channels together (domain transform,
 * recursive form): flat areas and faint texture level out, edges stay put.
 */
export function smoothKeepEdges(
  channels: Float32Array[],
  w: number,
  h: number,
  spatial: number,
  range: number,
  passes: number,
): void {
  const n = w * h
  const dx = new Float32Array(n)
  const dy = new Float32Array(n)
  const ratio = spatial / range
  for (const c of channels) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x
        if (x) dx[i] += Math.abs(c[i] - c[i - 1])
        if (y) dy[i] += Math.abs(c[i] - c[i - w])
      }
    }
  }
  const wx = new Float32Array(n)
  const wy = new Float32Array(n)
  for (let p = 0; p < passes; p++) {
    const s = (spatial * Math.sqrt(3) * 2 ** (passes - p - 1)) / Math.sqrt(4 ** passes - 1)
    const k = -Math.SQRT2 / s
    for (let i = 0; i < n; i++) {
      wx[i] = Math.exp(k * (1 + ratio * dx[i]))
      wy[i] = Math.exp(k * (1 + ratio * dy[i]))
    }
    for (const c of channels) {
      for (let y = 0; y < h; y++) {
        const row = y * w
        for (let i = row + 1; i < row + w; i++) c[i] += wx[i] * (c[i - 1] - c[i])
        for (let i = row + w - 2; i >= row; i--) c[i] += wx[i + 1] * (c[i + 1] - c[i])
      }
      for (let i = w; i < n; i++) c[i] += wy[i] * (c[i - w] - c[i])
      for (let i = n - w - 1; i >= 0; i--) c[i] += wy[i + w] * (c[i + w] - c[i])
    }
  }
}
