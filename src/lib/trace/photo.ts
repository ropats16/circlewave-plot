/**
 * Photo and painting -> line drawing.
 *
 * Works like someone inking over a photo: even out the light, flatten faint
 * texture, find dark lines and the dark side of edges along their direction
 * (flow-guided difference of Gaussians, two scales), then keep the strokes
 * that matter most within an ink budget. Strokes are centrelines, so a thin
 * line is drawn once.
 *
 * Pure and DOM-free.
 */
import { blur, boxMean, equalizeLocally, resizeChannel, smoothKeepEdges } from './filters'
import { joinStrokes } from './joins'
import { zhangSuenThin } from './skeleton'

export interface PhotoInput {
  /** Interleaved bytes. */
  data: ArrayLike<number>
  /** 1 = grey, 4 = RGBA (opaque). */
  channels: 1 | 4
  width: number
  height: number
}

export interface PhotoLines {
  skeleton: Uint8Array
  width: number
  height: number
  /** Source pixels per working pixel. */
  scale: number
  /** Strokes found but left out. */
  dropped: number
  /** Working pixels of join drawn where the picture has no edge. */
  visibleJoins: number
}

/** Longest side the lines are found at. */
const WORK_SIZE = 1200

/** Longest side the smallest pictures are enlarged to. */
const MIN_WORK_SIZE = 480

/**
 * How much longer a strip (panorama, tall screenshot) may be than a normal
 * picture, so its short side keeps enough pixels. 1 up to about 5:2.
 */
export function elongation(width: number, height: number): number {
  const ratio = Math.max(width, height) / Math.max(1, Math.min(width, height))
  return Math.min(2.5, Math.max(1, Math.sqrt(ratio / 2.5)))
}

const DX = [0, 1, 1, 1, 0, -1, -1, -1]
const DY = [-1, -1, 0, 1, 1, 1, 0, -1]

interface Flow {
  /** Unit vector along the edge. */
  tx: Float32Array
  ty: Float32Array
  /** 0..1: how much the surroundings agree on one direction. */
  coherence: Float32Array
}

/** Edge direction and its agreement from the colour structure tensor. */
function edgeFlow(channels: Float32Array[], w: number, h: number, sigma: number): Flow {
  const n = w * h
  const xx = new Float32Array(n)
  const yy = new Float32Array(n)
  const xy = new Float32Array(n)
  for (const c of channels) {
    for (let y = 0; y < h; y++) {
      const u = Math.max(0, y - 1) * w
      const d = Math.min(h - 1, y + 1) * w
      const m = y * w
      for (let x = 0; x < w; x++) {
        const l = Math.max(0, x - 1)
        const r = Math.min(w - 1, x + 1)
        const gx = (c[u + r] - c[u + l] + 2 * (c[m + r] - c[m + l]) + c[d + r] - c[d + l]) / 8
        const gy = (c[d + l] - c[u + l] + 2 * (c[d + x] - c[u + x]) + c[d + r] - c[u + r]) / 8
        xx[m + x] += gx * gx
        yy[m + x] += gy * gy
        xy[m + x] += gx * gy
      }
    }
  }
  const a = blur(xx, w, h, sigma)
  const b = blur(yy, w, h, sigma)
  const c = blur(xy, w, h, sigma)
  const tx = xx
  const ty = yy
  const coherence = xy
  for (let i = 0; i < n; i++) {
    const diff = a[i] - b[i]
    const root = Math.sqrt(diff * diff + 4 * c[i] * c[i])
    // Tangent angle = gradient angle + 90°.
    const angle = 0.5 * Math.atan2(2 * c[i], diff) + Math.PI / 2
    tx[i] = Math.cos(angle)
    ty[i] = Math.sin(angle)
    coherence[i] = root / (a[i] + b[i] + 0.05)
  }
  return { tx, ty, coherence }
}

/** How much darker each pixel is than its surroundings, across the edge. */
function darkerAcross(l: Float32Array, w: number, h: number, flow: Flow, sigma: number): Float32Array {
  const { tx, ty } = flow
  const wide = sigma * 1.6
  const stride = Math.max(1, sigma / 1.3)
  const r = Math.ceil((wide * 2.4) / stride)
  const kernel = new Float32Array(r + 1)
  const g = (i: number, s: number): number => Math.exp((-0.5 * (i * stride) ** 2) / (s * s))
  let sc = 0
  let ss = 0
  for (let i = 0; i <= r; i++) {
    sc += (i ? 2 : 1) * g(i, sigma)
    ss += (i ? 2 : 1) * g(i, wide)
  }
  for (let i = 0; i <= r; i++) kernel[i] = g(i, wide) / ss - g(i, sigma) / sc
  const mx = w - 1.001
  const my = h - 1.001
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const nx = -ty[i] * stride
      const ny = tx[i] * stride
      let s = kernel[0] * l[i]
      for (let k = -r; k <= r; k++) {
        if (k === 0) continue
        let px = x + k * nx
        let py = y + k * ny
        px = px < 0 ? 0 : px > mx ? mx : px
        py = py < 0 ? 0 : py > my ? my : py
        const x0 = px | 0
        const y0 = py | 0
        const fx = px - x0
        const j = y0 * w + x0
        const a = l[j] + fx * (l[j + 1] - l[j])
        const b = l[j + w] + fx * (l[j + w + 1] - l[j + w])
        s += kernel[k < 0 ? -k : k] * (a + (py - y0) * (b - a))
      }
      out[i] = s
    }
  }
  return out
}

/** Average along the edge direction: joins dashes, cancels grain. */
function averageAlong(src: Float32Array, w: number, h: number, flow: Flow, along: number): Float32Array {
  const { tx, ty } = flow
  const steps = Math.max(1, Math.round(along * 1.8))
  const wt = new Float32Array(steps + 1)
  let total = 1
  for (let k = 1; k <= steps; k++) total += 2 * (wt[k] = Math.exp((-0.5 * k * k) / (along * along)))
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      let s = src[i]
      for (let dir = -1; dir <= 1; dir += 2) {
        let px = x + 0.5
        let py = y + 0.5
        let vx = tx[i] * dir
        let vy = ty[i] * dir
        for (let k = 1; k <= steps; k++) {
          px += vx
          py += vy
          const qx = px < 0 ? 0 : px >= w ? w - 1 : px | 0
          const qy = py < 0 ? 0 : py >= h ? h - 1 : py | 0
          const j = qy * w + qx
          s += wt[k] * src[j]
          const turn = vx * tx[j] + vy * ty[j] < 0 ? -1 : 1
          vx = tx[j] * turn
          vy = ty[j] * turn
        }
      }
      out[i] = s / total
    }
  }
  return out
}

/** Crests of `ink` across the flow that reach `low`, connected to one reaching `high`. */
function crests(ink: Float32Array, flow: Flow, w: number, h: number, low: number, high: number): Uint8Array {
  const n = w * h
  const mask = new Uint8Array(n)
  const stack: number[] = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const v = ink[i]
      if (v < low) continue
      const nx = Math.round(-flow.ty[i])
      const ny = Math.round(flow.tx[i])
      const j = ny * w + nx
      if (v < ink[i + j] || v < ink[i - j]) continue
      mask[i] = 1
      if (v >= high) stack.push(i)
    }
  }
  const out = new Uint8Array(n)
  for (const s of stack) out[s] = 1
  while (stack.length) {
    const i = stack.pop()!
    for (let d = 0; d < 8; d++) {
      const j = i + DY[d] * w + DX[d]
      if (mask[j] && !out[j]) {
        out[j] = 1
        stack.push(j)
      }
    }
  }
  return out
}

/** Steepest change at each pixel, over all channels. */
function steepness(channels: Float32Array[], w: number, h: number): Float32Array {
  const out = new Float32Array(w * h)
  for (const c of channels) {
    for (let y = 1; y < h - 1; y++) {
      for (let i = y * w + 1; i < y * w + w - 1; i++) {
        const gx = c[i + 1] - c[i - 1]
        const gy = c[i + w] - c[i - w]
        out[i] += gx * gx + gy * gy
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(out[i])
  return out
}

interface Chain {
  pixels: number[]
  score: number
}

/** Split a 1px skeleton into chains between ends and junctions. */
function chains(skeleton: Uint8Array, w: number, h: number): number[][] {
  const n = w * h
  const degree = new Uint8Array(n)
  const near: number[] = []
  const neighbours = (i: number): number[] => {
    near.length = 0
    for (let d = 0; d < 8; d += 2) if (skeleton[i + DY[d] * w + DX[d]]) near.push(i + DY[d] * w + DX[d])
    for (let d = 1; d < 8; d += 2) {
      if (!skeleton[i + DY[d] * w + DX[d]]) continue
      if (skeleton[i + DX[d]] || skeleton[i + DY[d] * w]) continue
      near.push(i + DY[d] * w + DX[d])
    }
    return near
  }
  const live: number[] = []
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      if (!skeleton[i]) continue
      degree[i] = neighbours(i).length
      live.push(i)
    }
  }
  const seen = new Uint8Array(n)
  const out: number[][] = []
  const walk = (from: number, first: number): void => {
    const chain = [from]
    let prev = from
    let cur = first
    while (true) {
      chain.push(cur)
      if (degree[cur] !== 2) break
      seen[cur] = 1
      const nb = neighbours(cur)
      const next = nb[0] === prev ? nb[1] : nb[0]
      if (next === undefined || (seen[next] && degree[next] === 2)) break
      prev = cur
      cur = next
    }
    out.push(chain)
  }
  for (const i of live) {
    if (degree[i] === 2) continue
    if (degree[i] === 0) out.push([i])
    for (const j of [...neighbours(i)]) {
      if (degree[j] === 2 ? !seen[j] : j > i) walk(i, j)
    }
  }
  for (const i of live) {
    if (degree[i] === 2 && !seen[i]) {
      seen[i] = 1
      walk(i, neighbours(i)[0])
    }
  }
  return out
}

/**
 * Lines are found on lightness, so shapes that differ only in colour (a pink
 * flower on green) would vanish: add the picture's main colour contrast to it.
 */
function addColourContrast(l: Float32Array, a: Float32Array, b: Float32Array): void {
  const n = l.length
  let ml = 0
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) {
    ml += l[i]
    ma += a[i]
    mb += b[i]
  }
  ml /= n
  ma /= n
  mb /= n
  let aa = 0
  let bb = 0
  let ab = 0
  let la = 0
  let lb = 0
  for (let i = 0; i < n; i++) {
    const p = a[i] - ma
    const q = b[i] - mb
    aa += p * p
    bb += q * q
    ab += p * q
    la += p * (l[i] - ml)
    lb += q * (l[i] - ml)
  }
  const angle = 0.5 * Math.atan2(2 * ab, aa - bb)
  let ux = Math.cos(angle)
  let uy = Math.sin(angle)
  if (ux * la + uy * lb < 0) {
    ux = -ux
    uy = -uy
  }
  for (let i = 0; i < n; i++) l[i] = Math.max(0, Math.min(255, l[i] + ux * (a[i] - ma) + uy * (b[i] - mb)))
}

/**
 * How much each place differs in colour from the picture's rim, about 0.4 to
 * 1.7. A subject usually does; what surrounds it is what the rim shows.
 */
function standsOut(colours: Float32Array[], w: number, h: number): (i: number) => number {
  const G = 24
  const cells = new Float32Array(G * G)
  const at = (c: Float32Array, gx: number, gy: number): number =>
    c[Math.floor(((gy + 0.5) * h) / G) * w + Math.floor(((gx + 0.5) * w) / G)]
  const rim: number[][] = []
  for (let k = 0; k < G; k++) {
    for (const [x, y] of [[k, 0], [k, G - 1], [0, k], [G - 1, k]]) rim.push(colours.map((c) => at(c, x, y)))
  }
  let sum = 0
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      const own = colours.map((c) => at(c, x, y))
      const d = rim.map((r) => Math.hypot(...r.map((v, k) => (v - own[k]) * (k ? 2 : 1)))).sort((p, q) => p - q)
      sum += cells[y * G + x] = d[Math.floor(d.length * 0.3)]
    }
  }
  const mean = sum / cells.length + 8
  const soft = blur(cells, G, G, 1)
  return (i) => {
    const x = Math.min(G - 1, Math.floor(((i % w) * G) / w))
    const y = Math.min(G - 1, Math.floor((((i / w) | 0) * G) / h))
    return 0.4 + 0.65 * Math.min(2, soft[y * G + x] / mean)
  }
}

interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * The picture inside a frame, mount or canvas edge: a straight edge running
 * along nearly a whole side, close to it. Always leaves out a thin margin.
 */
function insideFrame(l: Float32Array, w: number, h: number, margin: number): Rect {
  const soft = blur(l, w, h, 1.5)
  const reach = 3
  const side = (length: number, depth: number, at: (along: number, deep: number) => number): number => {
    const limit = Math.floor(depth * 0.09)
    let found = 0
    const hits = new Int32Array(limit + 1)
    for (let u = 0; u < length; u++) {
      let last = -99
      for (let d = 1; d <= limit; d++) {
        if (Math.abs(at(u, d + 1) - at(u, d - 1)) < 9) continue
        for (let k = Math.max(last + 1, d - reach, 1); k <= Math.min(limit, d + reach); k++) hits[k]++
        last = Math.min(limit, d + reach)
      }
    }
    for (let d = 1; d <= limit; d++) if (hits[d] > 0.8 * length) found = d
    return Math.max(margin, found ? found + margin : 0)
  }
  return {
    x0: side(h, w, (u, d) => soft[u * w + d]),
    x1: w - side(h, w, (u, d) => soft[u * w + w - 1 - d]),
    y0: side(w, h, (u, d) => soft[d * w + u]),
    y1: h - side(w, h, (u, d) => soft[(h - 1 - d) * w + u]),
  }
}

export function photoLines(input: PhotoInput, threshold: number, invert: boolean, maxSize: number): PhotoLines {
  const { data, channels, width, height } = input
  const longest = Math.max(width, height)
  const strip = elongation(width, height)
  const target = Math.min(Math.min(WORK_SIZE, maxSize) * strip, Math.max(MIN_WORK_SIZE, longest * 3))
  const scale = longest / target
  const w = Math.max(4, Math.round(width / scale))
  const h = Math.max(4, Math.round(height / scale))
  const n = w * h
  /** Length unit: 1 at the size the constants were tuned for. */
  const unit = Math.max(w, h) / WORK_SIZE / strip

  // Lightness and two colour differences.
  const l = resizeChannel(data, width, height, channels, 0, w, h)
  const a = new Float32Array(n)
  const b = new Float32Array(n)
  if (channels === 4) {
    const g = resizeChannel(data, width, height, 4, 1, w, h)
    const bl = resizeChannel(data, width, height, 4, 2, w, h)
    for (let i = 0; i < n; i++) {
      const r = l[i]
      l[i] = 0.3 * r + 0.59 * g[i] + 0.11 * bl[i]
      a[i] = (r - g[i]) * 0.6
      b[i] = ((r + g[i]) / 2 - bl[i]) * 0.4
    }
  }
  addColourContrast(l, a, b)
  if (invert) for (let i = 0; i < n; i++) l[i] = 255 - l[i]

  // Even out the light.
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) hist[Math.min(255, l[i] | 0)]++
  const at = (q: number): number => {
    let acc = 0
    for (let i = 0; i < 256; i++) if ((acc += hist[i]) >= q * n) return i
    return 255
  }
  const lo = at(0.01)
  const gain = 255 / Math.max(24, at(0.99) - lo)
  for (let i = 0; i < n; i++) l[i] = Math.max(0, Math.min(255, (l[i] - lo) * gain))
  const raw = [Float32Array.from(l), Float32Array.from(a), Float32Array.from(b)]
  equalizeLocally(l, w, h, 6, 2.2)
  smoothKeepEdges([l, a, b], w, h, 10 * unit, 42, 3)

  const colours = [l, a, b]
  const flow = edgeFlow(colours, w, h, 2.2 * unit)
  const wide = edgeFlow(colours, w, h, 5 * unit)
  // Two scales: the fine one draws eyes and lips, the wider one makes a single
  // line of a thick stroke instead of its two sides.
  const near = darkerAcross(l, w, h, flow, Math.max(0.7, unit))
  const broad = darkerAcross(l, w, h, flow, Math.max(1.2, 1.6 * unit))
  // Pen strokes thicker still, only along clear runs: it would blot out an eye.
  const bold = darkerAcross(l, w, h, flow, Math.max(1.6, 2.6 * unit))
  for (let i = 0; i < n; i++) {
    near[i] = Math.max(near[i], 0.9 * broad[i])
    const run = Math.min(1, (wide.coherence[i] - 0.8) * 8)
    if (run <= 0 || bold[i] <= 0) continue
    // Lighter on both sides: a stroke. On one side only it is an edge, whose
    // line is already there.
    const dx = Math.round(-flow.ty[i] * 10 * unit)
    const dy = Math.round(flow.tx[i] * 10 * unit)
    const x = i % w
    const y = (i / w) | 0
    if (x < Math.abs(dx) || y < Math.abs(dy) || x + Math.abs(dx) >= w || y + Math.abs(dy) >= h) continue
    const step = dy * w + dx
    if (Math.min(l[i + step], l[i - step]) > l[i] + 20) near[i] = Math.max(near[i], 1.15 * run * bold[i])
  }
  const fine = averageAlong(near, w, h, flow, 5 * unit)

  // What survives a strong blur is the shape of things; texture averages out.
  const coarse = raw.map((c) => blur(c, w, h, 5 * unit))
  const shape = steepness(coarse, w, h)
  const form = steepness(coarse.map((c) => blur(c, w, h, 8 * unit)), w, h)
  const stands = standsOut(coarse, w, h)

  const bias = 2 ** ((threshold - 0.5) * 3)
  const mask = crests(fine, flow, w, h, 1.1 * bias, 3 * bias)
  const inside = insideFrame(raw[0], w, h, Math.round(Math.max(2, 7 * unit)))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < inside.x0 || y < inside.y0 || x >= inside.x1 || y >= inside.y1) mask[y * w + x] = 0
    }
  }
  const skeleton = zhangSuenThin(mask, w, h)

  // Busy, directionless surroundings: grass, leaves, gravel, wool.
  const busy = new Float32Array(n)
  for (let i = 0; i < n; i++) busy[i] = skeleton[i] ? Math.max(0, 0.85 - wide.coherence[i]) * 1.2 : 0
  const texture = boxMean(busy, w, h, Math.round(32 * unit))

  const all = chains(skeleton, w, h)
  // Orderly strokes everywhere (Van Gogh, Munch) are the picture, not texture.
  let total = 0
  let orderly = 0
  for (const pixels of all) {
    let coh = 0
    for (const i of pixels) coh += wide.coherence[i]
    total += pixels.length
    orderly += coh ** 2 / pixels.length
  }
  const ramp = (v: number, from: number, to: number): number => Math.max(0, Math.min(1, (v / unit - from) / (to - from)))
  const painterly = ramp(orderly, 26000, 38000)
  // Texture nearly everywhere (forest, rock): leaving it all out leaves nothing.
  const rugged = ramp(total, 70000, 95000)

  const list: Chain[] = []
  for (const pixels of all) {
    let ink = 0
    let edge = 0
    let coh = 0
    let tex = 0
    let out = 0
    let mx = 0
    let my = 0
    for (const i of pixels) {
      ink += Math.min(30, fine[i])
      edge += Math.min(6, 0.13 * shape[i] + 0.3 * form[i])
      coh += wide.coherence[i]
      tex += texture[i]
      out += stands(i)
      mx += i % w
      my += (i / w) | 0
    }
    const m = pixels.length
    const len = m / unit
    const centre = Math.hypot(mx / m / w - 0.5, my / m / h - 0.5)
    const strength = (ink / m) ** 0.5
    const calm = Math.exp(-(tex / m) * 48 * (1 - 0.55 * painterly))
    // Long strokes carry the outline; short dark ones in calm places are the
    // eyes, mouths and buttons.
    const first = pixels[0]
    const last = pixels[m - 1]
    const gap = Math.hypot((first % w) - (last % w), ((first / w) | 0) - ((last / w) | 0))
    const ring = len > 16 && len < 160 && gap < 0.2 * m ? 1.8 * calm : 0
    const size = Math.max(ring, (Math.min(len, 220) / 60) ** 0.6, len > 7 ? 0.95 * calm * Math.min(1, ink / m / 9) : 0)
    const score =
      size *
      strength *
      (0.05 + edge / m) *
      (0.4 + Math.max((coh / m) ** 2, 0.7 * calm)) *
      calm *
      (out / m) *
      (1.2 - 0.6 * centre)
    list.push({ pixels, score })
  }
  const out = new Uint8Array(n)
  const worth = new Float32Array(n)
  const support = new Float32Array(n)
  for (const c of list) for (const i of c.pixels) support[i] = Math.min(1, fine[i] / 3)
  const kept = spend(list, w, unit, {
    most: ((24000 + 22000 * painterly) * unit) / bias,
    least: ((6000 + 6000 * rugged) * unit) / bias,
    floor: 0.3 * bias * (1 - 0.4 * painterly),
  }, (c) => {
    for (const i of c.pixels) {
      out[i] = 1
      worth[i] = 0.6 + Math.min(2, c.score)
    }
  })
  const visibleJoins = joinStrokes(out, w, h, { support, worth, price: 1.5 })
  const thin = zhangSuenThin(out, w, h)
  trimThorns(thin, w, h, 9 * unit)
  return { skeleton: thin, width: w, height: h, scale, dropped: list.length - kept, visibleJoins }
}

/** Remove stubs that stick out of the side of a stroke. */
function trimThorns(skeleton: Uint8Array, w: number, h: number, longest: number): void {
  const touching = (i: number): number => {
    let k = 0
    for (let d = 0; d < 8; d++) k += skeleton[i + DY[d] * w + DX[d]]
    return k
  }
  for (const c of chains(skeleton, w, h)) {
    if (c.length < 2 || c.length > longest) continue
    const a = touching(c[0]) <= 1
    const b = touching(c[c.length - 1]) <= 1
    if (a === b) continue
    for (const i of a ? c.slice(0, -1) : c.slice(1)) skeleton[i] = 0
  }
}

interface Budget {
  /** Pixels of ink never to exceed. */
  most: number
  /** Up to this much, weaker strokes are fine too. */
  least: number
  /** Lowest score worth drawing. */
  floor: number
}

/**
 * Take the best strokes first until the ink runs out. A stroke counts for less
 * where a lot is drawn already, so ink spreads over the picture.
 */
function spend(
  list: Chain[],
  w: number,
  unit: number,
  ink: Budget,
  take: (c: Chain) => void,
): number {
  const { most, least, floor } = ink
  const cell = Math.max(4, Math.round(48 * unit))
  const cols = Math.ceil(w / cell)
  const drawn = new Map<number, number>()
  const cellOf = (i: number): number => Math.floor(((i / w) | 0) / cell) * cols + Math.floor((i % w) / cell)
  const value = (c: Chain): number => {
    let s = 0
    for (const i of c.pixels) s += drawn.get(cellOf(i)) ?? 0
    return c.score / (1 + s / c.pixels.length / (150 * unit))
  }
  let used = 0
  // Values only fall, so re-check the top of a coarse queue until it holds.
  const SLOTS = 400
  const slot = (v: number): number => Math.max(0, Math.min(SLOTS - 1, Math.floor(60 * Math.log2(1 + v))))
  const queue: Chain[][] = Array.from({ length: SLOTS }, () => [])
  // A picture of faint or busy things still deserves a drawing.
  const enough = (v: number): boolean => v >= floor || (used < least && v >= 0.5 * floor)
  for (const c of list) if (c.score >= 0.5 * floor) queue[slot(c.score)].push(c)
  let kept = 0
  for (let s = SLOTS - 1; s >= 0; s--) {
    while (queue[s].length) {
      const c = queue[s].pop()!
      const v = value(c)
      if (!enough(v)) continue
      const t = slot(v)
      if (t < s) {
        queue[t].push(c)
        continue
      }
      if (used >= most) return kept
      take(c)
      kept++
      used += c.pixels.length
      for (const i of c.pixels) {
        const k = cellOf(i)
        drawn.set(k, (drawn.get(k) ?? 0) + 1)
      }
    }
  }
  return kept
}
