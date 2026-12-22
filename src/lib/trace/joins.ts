/**
 * Joins loose strokes into one connected drawing before the pen tour.
 *
 * A join follows the faintest visible edge between two pieces, so it reads as
 * part of the picture instead of a ruled line across it. Pieces that are not
 * worth the join it takes to reach them are left out.
 *
 * Pure and DOM-free.
 */

const DX = [0, 1, 1, 1, 0, -1, -1, -1]
const DY = [-1, -1, 0, 1, 1, 1, 0, -1]
const DIAG = [2, 3, 2, 3, 2, 3, 2, 3]

/** Extra cost of leaving a stroke anywhere but at its end. */
const SIDE_COST = 40

export interface JoinOptions {
  /** 0..1 per pixel: how well a line hides here. */
  support: Float32Array
  /** Value of each drawn pixel; a piece is worth the sum. */
  worth: Float32Array
  /** Worth needed per pixel of visible join. */
  price: number
}

interface Join {
  a: number
  b: number
  /** Pixels either side of the border where the two pieces meet. */
  p: number
  q: number
  cost: number
}

/** Edits `mask` in place. Returns the length of visible (unsupported) joins. */
export function joinStrokes(mask: Uint8Array, w: number, h: number, options: JoinOptions): number {
  const { support, worth, price } = options
  const n = w * h
  const label = new Int32Array(n).fill(-1)
  const value: number[] = []
  const stack: number[] = []
  const inside = (i: number, d: number): number => {
    const x = (i % w) + DX[d]
    const y = ((i / w) | 0) + DY[d]
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x
  }
  for (let s = 0; s < n; s++) {
    if (!mask[s] || label[s] >= 0) continue
    const id = value.length
    let sum = 0
    label[s] = id
    stack.push(s)
    while (stack.length) {
      const i = stack.pop()!
      sum += worth[i]
      for (let d = 0; d < 8; d++) {
        const j = inside(i, d)
        if (j >= 0 && mask[j] && label[j] < 0) {
          label[j] = id
          stack.push(j)
        }
      }
    }
    value.push(sum)
  }
  const count = value.length
  if (count < 2) return 0

  // Grow every piece at once; costs are small integers, so buckets do.
  const RING = 64
  const buckets: number[][] = Array.from({ length: RING }, () => [])
  const dist = new Int32Array(n).fill(0x7fffffff)
  const from = new Int32Array(n).fill(-1)
  let pending = 0
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue
    let near = 0
    for (let d = 0; d < 8; d++) {
      const j = inside(i, d)
      if (j >= 0 && mask[j]) near++
    }
    // Leaving from the end of a stroke continues it; from its side is a rung.
    const t = near <= 1 ? 0 : SIDE_COST
    dist[i] = t
    buckets[t].push(i)
    pending++
  }
  const step = (i: number): number => 1 + Math.round(5 * (1 - support[i]))
  for (let t = 0; pending > 0; t++) {
    const bucket = buckets[t % RING]
    for (let k = 0; k < bucket.length; k++) {
      const i = bucket[k]
      pending--
      if (dist[i] !== t) continue
      for (let d = 0; d < 8; d++) {
        const j = inside(i, d)
        if (j < 0) continue
        const c = t + step(j) * DIAG[d]
        if (c < dist[j]) {
          dist[j] = c
          from[j] = i
          label[j] = label[i]
          buckets[c % RING].push(j)
          pending++
        }
      }
    }
    bucket.length = 0
  }

  // Cheapest meeting point per pair of neighbours, then a spanning tree.
  const best = new Map<number, Join>()
  for (let i = 0; i < n; i++) {
    const x = i % w
    for (const j of [x + 1 < w ? i + 1 : -1, i + w < n ? i + w : -1]) {
      if (j < 0 || label[i] === label[j]) continue
      const [a, b, p, q] = label[i] < label[j] ? [label[i], label[j], i, j] : [label[j], label[i], j, i]
      const cost = dist[i] + dist[j]
      const key = a * count + b
      const old = best.get(key)
      if (!old || cost < old.cost) best.set(key, { a, b, p, q, cost })
    }
  }
  const root = new Int32Array(count).map((_, i) => i)
  const find = (i: number): number => {
    while (root[i] !== i) i = root[i] = root[root[i]]
    return i
  }
  const tree: Join[][] = Array.from({ length: count }, () => [])
  for (const e of [...best.values()].sort((u, v) => u.cost - v.cost)) {
    const a = find(e.a)
    const b = find(e.b)
    if (a === b) continue
    root[a] = b
    tree[e.a].push(e)
    tree[e.b].push(e)
  }

  const path = (e: Join): number[] => {
    const left: number[] = []
    for (let i = e.p; i >= 0; i = from[i]) left.push(i)
    left.reverse()
    for (let i = e.q; i >= 0; i = from[i]) left.push(i)
    return left
  }
  const visible = (pixels: number[]): number => {
    let s = 0
    for (const i of pixels) if (!mask[i]) s += 1 - support[i]
    return s
  }

  // From the most valuable piece outwards: keep a branch when it is worth
  // more than its join.
  let top = 0
  for (let i = 1; i < count; i++) if (value[i] > value[top]) top = i
  const order = [top]
  const parent: (Join | null)[] = new Array(count).fill(null)
  const seen = new Uint8Array(count)
  seen[top] = 1
  for (let k = 0; k < order.length; k++) {
    const i = order[k]
    for (const e of tree[i]) {
      const j = e.a === i ? e.b : e.a
      if (seen[j]) continue
      seen[j] = 1
      parent[j] = e
      order.push(j)
    }
  }
  const paths: (number[] | null)[] = new Array(count).fill(null)
  const keep = new Uint8Array(count)
  for (let k = order.length - 1; k > 0; k--) {
    const i = order[k]
    const e = parent[i]!
    const up = e.a === i ? e.b : e.a
    const pixels = path(e)
    const gain = value[i] - price * visible(pixels)
    if (gain <= 0) continue
    keep[i] = 1
    value[up] += gain
    paths[i] = pixels
  }
  keep[top] = 1
  for (const i of order) {
    if (i === top) continue
    const e = parent[i]!
    keep[i] &= keep[e.a === i ? e.b : e.a]
  }

  let shown = 0
  const lines: number[][] = []
  for (let i = 0; i < count; i++) {
    const pixels = paths[i]
    if (!keep[i] || !pixels) continue
    shown += visible(pixels)
    lines.push(pixels)
  }
  for (let i = 0; i < n; i++) if (mask[i] && !keep[label[i]]) mask[i] = 0
  for (const pixels of lines) drawJoin(mask, w, pixels, support)
  return shown
}

/** Draw supported stretches as found; cross empty stretches in a straight line. */
function drawJoin(mask: Uint8Array, w: number, pixels: number[], support: Float32Array): void {
  let a = 0
  while (a < pixels.length) {
    if (mask[pixels[a]] || support[pixels[a]] > 0.4) {
      mask[pixels[a++]] = 1
      continue
    }
    let b = a
    while (b < pixels.length && !mask[pixels[b]] && support[pixels[b]] <= 0.4) b++
    const p = pixels[Math.max(0, a - 1)]
    const q = pixels[Math.min(pixels.length - 1, b)]
    let x = p % w
    let y = (p / w) | 0
    const dx = (q % w) - x
    const dy = ((q / w) | 0) - y
    const steps = Math.max(1, Math.abs(dx), Math.abs(dy))
    for (let k = 0; k <= steps; k++) {
      mask[Math.round(y + (dy * k) / steps) * w + Math.round(x + (dx * k) / steps)] = 1
    }
    x = y = 0
    a = b
  }
}
