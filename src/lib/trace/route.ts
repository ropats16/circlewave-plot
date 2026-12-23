/**
 * Is this a line drawing or a photo?
 *
 * A line drawing is ink on one ground: paper (white, cream, unevenly lit) or a
 * plain dark backdrop. So fit a smooth sheet of light to the picture, and see
 * how much of the picture lies on it, and how much is neither sheet nor ink but
 * tone: skin, shading, coloured fills, sky. Tone needs the photo tracer.
 *
 * Pure and DOM-free.
 */

export interface GroundFit {
  /** Share of tiles whose ground follows the sheet. */
  even: number
  /** Share of pixels on the sheet. */
  ground: number
  /** Share of pixels that are flat, in-between tone. */
  tone: number
  /** Share of what is drawn that is shaded inside, as a photo's subject is. Strokes
   *  are too thin to have an inside, and solid shapes are the same all over. */
  shaded: number
  /** How far ink stands off the ground, 0..255. */
  contrast: number
  /** Light level of the sheet at a pixel. */
  sheet: (x: number, y: number) => number
}

const TILES = 16

/** Fit the ground of dark-on-light art. Pass inverted grey for light-on-dark.
 *  With `rgba`, a coloured area as light as the ground counts as tone. */
export function fitGround(gray: Uint8Array, w: number, h: number, rgba?: ArrayLike<number>): GroundFit {
  const tiles: { x: number; y: number; v: number; weight: number }[] = []
  const hist = new Uint32Array(256)
  const nx = Math.max(1, Math.min(TILES, w >> 2))
  const ny = Math.max(1, Math.min(TILES, h >> 2))
  const stride = Math.max(1, Math.floor(Math.min(w / nx, h / ny) / 24))
  for (let ty = 0; ty < ny; ty++) {
    for (let tx = 0; tx < nx; tx++) {
      hist.fill(0)
      let n = 0
      for (let y = Math.floor((ty * h) / ny); y < Math.floor(((ty + 1) * h) / ny); y += stride) {
        for (let x = Math.floor((tx * w) / nx); x < Math.floor(((tx + 1) * w) / nx); x += stride) {
          hist[gray[y * w + x]]++
          n++
        }
      }
      let acc = 0
      let v = 255
      while (v > 0 && (acc += hist[v]) < 0.3 * n) v--
      tiles.push({ x: (2 * (tx + 0.5)) / nx - 1, y: (2 * (ty + 0.5)) / ny - 1, v, weight: 1 })
    }
  }

  // Quadratic surface, refitted a few times without the tiles that miss it.
  // Start from the brighter tiles: ground is brighter than what is drawn on it.
  const sorted = tiles.map((t) => t.v).sort((a, b) => a - b)
  const middle = sorted[sorted.length >> 1]
  for (const t of tiles) t.weight = t.v >= middle * 0.6 ? 1 : 0.02
  let c = [middle, 0, 0, 0, 0, 0]
  const basis = (x: number, y: number): number[] => [1, x, y, x * x, y * y, x * y]
  const at = (x: number, y: number): number => c[0] + x * (c[1] + c[3] * x + c[5] * y) + y * (c[2] + c[4] * y)
  const slack = (v: number): number => 7 + 0.05 * Math.max(0, v)
  for (let round = 0; round < 8; round++) {
    const m = Array.from({ length: 6 }, () => new Array<number>(7).fill(0))
    for (const t of tiles) {
      const f = basis(t.x, t.y)
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) m[i][j] += t.weight * f[i] * f[j]
        m[i][6] += t.weight * f[i] * t.v
      }
    }
    for (let i = 1; i < 6; i++) m[i][i] += 0.05
    c = solve(m) ?? c
    for (const t of tiles) {
      const r = (t.v - at(t.x, t.y)) / slack(t.v)
      t.weight = 1 / (1 + r * r * (r < 0 ? 1 : 0.5)) ** 1.5
    }
  }
  let even = 0
  for (const t of tiles) if (Math.abs(t.v - at(t.x, t.y)) < 1.6 * slack(t.v)) even++

  const sheet = (x: number, y: number): number => at((2 * (x + 0.5)) / w - 1, (2 * (y + 0.5)) / h - 1)

  // Ink level: the darkest few per mille below the sheet.
  const drop = new Uint32Array(256)
  const step = Math.max(1, Math.round(Math.max(w, h) / 500))
  let total = 0
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      drop[Math.max(0, Math.min(255, Math.round(sheet(x, y) - gray[y * w + x])))]++
      total++
    }
  }
  let acc = 0
  let contrast = 255
  while (contrast > 0 && (acc += drop[contrast]) < 0.004 * total) contrast--

  const near = Math.max(9, 0.14 * contrast)
  const reach = Math.max(1, Math.round(Math.max(w, h) / 400))
  let ground = 0
  let tone = 0
  // Colour differences of the ground pixels, to find coloured fills on it.
  const reds: number[] = []
  const blues: number[] = []
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const v = gray[y * w + x]
      const d = sheet(x, y) - v
      if (Math.abs(d) <= near) {
        ground++
        if (rgba) {
          const o = 4 * (y * w + x)
          reds.push(rgba[o] - rgba[o + 1])
          blues.push(rgba[o + 2] - rgba[o + 1])
        }
        continue
      }
      if (d > 0.72 * contrast) continue
      let lo = v
      let hi = v
      for (let oy = -reach; oy <= reach; oy += reach) {
        for (let ox = -reach; ox <= reach; ox += reach) {
          const u = gray[Math.max(0, Math.min(h - 1, y + oy)) * w + Math.max(0, Math.min(w - 1, x + ox))]
          if (u < lo) lo = u
          if (u > hi) hi = u
        }
      }
      if (hi - lo < Math.max(10, 0.2 * contrast)) tone++
    }
  }
  if (reds.length) {
    const mid = (a: number[]): number => [...a].sort((p, q) => p - q)[a.length >> 1]
    const r = mid(reds)
    const b = mid(blues)
    for (let i = 0; i < reds.length; i++) if (Math.hypot(reds[i] - r, blues[i] - b) > 45) tone++
  }
  const shaded = shading(gray, w, h, step, sheet, near)
  return { even: even / tiles.length, ground: ground / total, tone: tone / total, shaded, contrast, sheet }
}

/** Of the pixels off the ground, the share that lies deep inside a shape and
 *  differs from that shape's usual level. */
function shading(gray: Uint8Array, w: number, h: number, step: number, sheet: GroundFit['sheet'], near: number): number {
  const cols = Math.ceil(w / step)
  const rows = Math.ceil(h / step)
  const reach = Math.max(2, Math.round(Math.max(cols, rows) / 140))
  // Summed area table of ground pixels, to ask whether a square holds any.
  const sums = new Uint32Array((cols + 1) * (rows + 1))
  let off = 0
  for (let y = 0; y < rows; y++) {
    let row = 0
    for (let x = 0; x < cols; x++) {
      if (Math.abs(sheet(x * step, y * step) - gray[y * step * w + x * step]) <= near) row++
      else off++
      sums[(y + 1) * (cols + 1) + x + 1] = sums[y * (cols + 1) + x + 1] + row
    }
  }
  const levels = new Uint32Array(256)
  let deep = 0
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const x0 = Math.max(0, x - reach)
      const x1 = Math.min(cols, x + reach + 1)
      const y0 = Math.max(0, y - reach) * (cols + 1)
      const y1 = Math.min(rows, y + reach + 1) * (cols + 1)
      if (sums[y1 + x1] - sums[y0 + x1] - sums[y1 + x0] + sums[y0 + x0] > 0) continue
      levels[gray[y * step * w + x * step]]++
      deep++
    }
  }
  // The usual level: the fullest band of the histogram.
  const band = Math.round(near)
  let usual = 0
  for (let v = 0; v < 256; v++) {
    let n = 0
    for (let u = Math.max(0, v - band); u <= Math.min(255, v + band); u++) n += levels[u]
    if (n > usual) usual = n
  }
  return off > 0 ? (deep - usual) / off : 0
}

export interface Route {
  mode: 'lineart' | 'photo'
  /** Light lines on a dark ground. */
  light: boolean
  /** Ground of the polarity in use. */
  fit: GroundFit
}

/** Line art was asked for, but this is a photo: there are no lines to follow. */
export function lacksLines(fit: GroundFit): boolean {
  return fit.tone > 0.1 || fit.ground < 0.5
}

function isLineArt(f: GroundFit): boolean {
  if (f.contrast < 28 || f.ground < 0.66 || f.even < 0.7) return false
  // A photo or a shaded sketch on a plain backdrop: mostly ground, but not lines.
  if (f.shaded > 0.035) return false
  // A solid shape or a big logo leaves less ground, but has no tone at all.
  return f.even >= 0.9 ? f.tone <= 0.06 : f.tone <= 0.012
}

/** Decide between line art and photo, and which way round the ink is. */
export function chooseRoute(
  gray: Uint8Array,
  w: number,
  h: number,
  mode: 'auto' | 'lineart' | 'photo',
  invert: boolean,
  rgba?: ArrayLike<number>,
): Route {
  const flipped = gray.map((v) => 255 - v)
  if (invert) {
    const fit = fitGround(flipped, w, h, rgba)
    return { mode: mode === 'auto' ? (isLineArt(fit) ? 'lineart' : 'photo') : mode, light: true, fit }
  }
  const dark = fitGround(gray, w, h, rgba)
  if (mode === 'photo' || isLineArt(dark)) return { mode: mode === 'photo' ? 'photo' : 'lineart', light: false, fit: dark }
  const light = fitGround(flipped, w, h, rgba)
  if (isLineArt(light)) return { mode: 'lineart', light: true, fit: light }
  return { mode: mode === 'auto' ? 'photo' : mode, light: false, fit: dark }
}

/** Line art with the light evened out: ground becomes white, ink stays dark. */
export function levelGround(gray: Uint8Array, w: number, h: number, light: boolean, fit: GroundFit): Uint8Array {
  let lo = Infinity
  let hi = -Infinity
  for (let y = 0; y <= 8; y++) {
    for (let x = 0; x <= 8; x++) {
      const v = fit.sheet((x * (w - 1)) / 8, (y * (h - 1)) / 8)
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
  }
  // An even sheet needs nothing, and a bad fit would do harm.
  if (hi - lo < 25 || fit.even < 0.8) return gray
  const out = new Uint8Array(gray.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const v = light ? 255 - gray[i] : gray[i]
      const u = Math.min(255, (v * 250) / Math.max(24, fit.sheet(x, y)))
      out[i] = light ? 255 - u : u
    }
  }
  return out
}

/** Gauss-Jordan on an augmented matrix. */
function solve(m: number[][]): number[] | null {
  const n = m.length
  for (let i = 0; i < n; i++) {
    let p = i
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[p][i])) p = r
    if (Math.abs(m[p][i]) < 1e-9) return null
    ;[m[i], m[p]] = [m[p], m[i]]
    for (let r = 0; r < n; r++) {
      if (r === i) continue
      const f = m[r][i] / m[i][i]
      for (let k = i; k <= n; k++) m[r][k] -= f * m[i][k]
    }
  }
  return m.map((row, i) => row[n] / row[i])
}
