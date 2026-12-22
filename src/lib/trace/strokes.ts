/**
 * Whole-stroke vectorization of a skeleton graph.
 *
 * Thinning is only trustworthy along the clean middle of a stroke. Near
 * junctions and corners the skeleton is pulled off the true centerline (an X
 * splits into two Ys, corners get chamfered), and anything fitted between
 * those points inherits the error as an S-bend. So:
 *  1. Measure sub-pixel centers along each edge; drop points whose
 *     cross-section is contaminated by a junction or corner.
 *  2. Corners become nodes, so they are solved exactly like junctions.
 *  3. Merge nodes when all their strokes, extrapolated, meet in one point.
 *  4. Re-solve each node as the intersection of its extrapolated strokes.
 *  5. Fit ONE curve per stroke, straight through every junction it crosses,
 *     then cut it back into edges at the nodes.
 *
 * Pure and DOM-free; coordinates are source pixels (pixel centers at +0.5).
 */
import { fitCubics, sampleCubics } from './fit'
import { findCorners, measureCenterline, smoothChain, type InkMap } from './smooth'

export interface StrokeEdge {
  u: number
  v: number
  /** Interleaved chain from node u to node v, one sample per skeleton pixel. */
  pts: Float32Array
  compId: number
  /** Closed loop without any junction (u === v). */
  pureLoop: boolean
}

export interface StrokeOptions {
  ink?: InkMap
  sigma: number
  cornerAngle: number
  throughAngle: number
  tolerance: number
}

export interface StrokeGraph {
  nodesX: number[]
  nodesY: number[]
  edges: { u: number; v: number; pts: Float32Array; compId: number }[]
}

/** Local line model of an edge end: passes (x,y), unit direction (dx,dy) leaving the node. */
interface EndLine {
  x: number
  y: number
  dx: number
  dy: number
}

interface Work {
  u: number
  v: number
  compId: number
  /** Clean centers, in order u -> v (may be empty for very short edges). */
  clean: Float64Array
  raw: Float32Array
  length: number
  /** Typical stroke width (px); windows and tolerances scale with it. */
  w: number
  loop: boolean
  /** Tiny loop hanging off one node (a dot or ring): kept as drawn. */
  ring: boolean
  alive: boolean
}

const STEP = 0.75

function chainLength(p: ArrayLike<number>): number {
  let l = 0
  for (let i = 2; i < p.length; i += 2) l += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1])
  return l
}

function median(a: ArrayLike<number>): number {
  if (a.length === 0) return 0
  const s = Float64Array.from(a).sort()
  return s[s.length >> 1]
}

/** Median of the measured (non-zero) stroke widths, from at most ~500 samples. */
function typicalWidth(widths: Float32Array[]): number {
  let n = 0
  for (const w of widths) n += w.length
  const stride = Math.max(1, Math.floor(n / 500))
  const pick: number[] = []
  let i = 0
  for (const w of widths) {
    for (; i < w.length; i += stride) if (w[i] > 0) pick.push(w[i])
    i -= w.length
  }
  return median(pick)
}

/** Least-squares y = a + bx + cx² (c = 0 when `quad` is false). */
function fitPoly(xs: number[], ys: number[], quad: boolean): [number, number, number, number] {
  const n = xs.length
  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], xx = x * x
    s1 += x; s2 += xx; s3 += xx * x; s4 += xx * xx
    t0 += y; t1 += x * y; t2 += xx * y
  }
  let a = t0 / n, b = 0, c = 0
  if (quad) {
    const det = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2)
    if (Math.abs(det) > 1e-9) {
      a = (t0 * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - s3 * t2) + s2 * (t1 * s3 - s2 * t2)) / det
      b = (n * (t1 * s4 - t2 * s3) - t0 * (s1 * s4 - s3 * s2) + s2 * (s1 * t2 - t1 * s2)) / det
      c = (n * (s2 * t2 - s3 * t1) - s1 * (s1 * t2 - t1 * s2) + t0 * (s1 * s3 - s2 * s2)) / det
    }
  } else {
    const det = n * s2 - s1 * s1
    if (Math.abs(det) > 1e-9) {
      b = (n * t1 - s1 * t0) / det
      a = (t0 - b * s1) / n
    }
  }
  let max = 0
  for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(a + b * xs[i] + c * xs[i] * xs[i] - ys[i]))
  return [a, b, c, max]
}

/** Up to `reach` px of clean points nearest to one end, ordered away from it. */
function endPoints(w: Work, atStart: boolean, reach: number): number[] {
  const p = w.clean
  const n = p.length >> 1
  const out: number[] = []
  let acc = 0
  for (let k = 0; k < n; k++) {
    const i = atStart ? k : n - 1 - k
    if (k > 0) {
      const j = atStart ? i - 1 : i + 1
      acc += Math.hypot(p[2 * i] - p[2 * j], p[2 * i + 1] - p[2 * j + 1])
      if (acc > reach) break
    }
    out.push(p[2 * i], p[2 * i + 1])
  }
  return out
}

/** Extrapolate an edge end toward (ox, oy); curvature is used only if a line does not fit. */
function endLine(w: Work, atStart: boolean, ox: number, oy: number): EndLine | null {
  const scale = Math.max(1, w.w / 4)
  let q = endPoints(w, atStart, 12 * scale)
  if (q.length < 6 || w.ring) return null
  const frame = (p: number[]): { xs: number[]; ys: number[]; dx: number; dy: number } => {
    let dx = p[p.length - 2] - p[0]
    let dy = p[p.length - 1] - p[1]
    const l = Math.hypot(dx, dy) || 1
    dx /= l
    dy /= l
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i < p.length; i += 2) {
      xs.push((p[i] - ox) * dx + (p[i + 1] - oy) * dy)
      ys.push(-(p[i] - ox) * dy + (p[i + 1] - oy) * dx)
    }
    return { xs, ys, dx, dy }
  }
  let f = frame(q)
  let [a, b, , err] = fitPoly(f.xs, f.ys, false)
  // Residue sits nearest the node: look for a straight run just behind it.
  for (let skip = 1; skip <= 5 && err > 0.25 * scale && q.length >= 14; skip++) {
    const rest = frame(q.slice(2 * Math.round(skip * scale)))
    if (rest.xs.length < 6) break
    const line = fitPoly(rest.xs, rest.ys, false)
    if (line[3] <= 0.15 * scale) {
      f = rest
      ;[a, b, , err] = line
    }
  }
  if (err > 0.25 * scale) {
    let c = 0
    if (q.length >= 18) [a, b, c, err] = fitPoly(f.xs, f.ys, true)
    if (q.length < 18 || err > 0.4 * scale || Math.abs(c) > 0.06 || Math.abs(b) > 1.2) {
      q = q.slice(0, 2 * Math.round(6 * scale))
      f = frame(q)
      ;[a, b] = fitPoly(f.xs, f.ys, false)
    }
  }
  const l = Math.hypot(1, b)
  return {
    x: ox - a * f.dy,
    y: oy + a * f.dx,
    dx: (f.dx - b * f.dy) / l,
    dy: (f.dy + b * f.dx) / l,
  }
}

/** Point closest to all weighted lines, weakly tied to (ox, oy). */
function meet(lines: EndLine[], weights: number[], ox: number, oy: number, tie: number): [number, number] {
  let xx = tie, xy = 0, yy = tie, bx = 0, by = 0
  for (let i = 0; i < lines.length; i++) {
    const { x, y, dx, dy } = lines[i]
    const w = weights[i]
    const nx = -dy
    const ny = dx
    const d = (x - ox) * nx + (y - oy) * ny
    xx += w * nx * nx
    xy += w * nx * ny
    yy += w * ny * ny
    bx += w * nx * d
    by += w * ny * d
  }
  const det = xx * yy - xy * xy
  if (!(det > 1e-12)) return [ox, oy]
  return [ox + (bx * yy - by * xy) / det, oy + (by * xx - bx * xy) / det]
}

function lineDist(l: EndLine, x: number, y: number): number {
  return Math.abs((x - l.x) * -l.dy + (y - l.y) * l.dx)
}

export function vectorizeStrokes(
  nodesX: number[],
  nodesY: number[],
  input: StrokeEdge[],
  opts: StrokeOptions,
): StrokeGraph {
  const { ink, sigma, cornerAngle, throughAngle, tolerance } = opts
  const X = nodesX.slice()
  const Y = nodesY.slice()

  // 1. Sub-pixel centers + stroke width per sample.
  let W = 1
  if (ink) {
    let area = 0
    for (let i = 0; i < ink.cov.length; i++) area += ink.cov[i]
    let total = 0
    for (const e of input) total += chainLength(e.pts)
    W = Math.max(1, Math.min(40, area / Math.max(1, total)))
  }
  const measured = input.map((e) => {
    const smooth = smoothChain(e.pts, { sigma: Math.max(sigma, W / 4), cornerAngle, closed: e.pureLoop })
    return ink
      ? measureCenterline(smooth, ink, e.pureLoop, W)
      : { pts: smooth, width: new Float32Array(smooth.length >> 1).fill(1) }
  })
  W = Math.max(1, typicalWidth(measured.map((m) => m.width)))

  // 2. Split at corners; keep only clean samples of each piece.
  const works: Work[] = []
  const addWork = (
    u: number,
    v: number,
    compId: number,
    pts: Float32Array,
    width: Float32Array,
    loop: boolean,
  ): void => {
    const n = pts.length >> 1
    const cum = new Float64Array(n)
    for (let i = 1; i < n; i++) {
      cum[i] = cum[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1])
    }
    const len = cum[n - 1]
    const typical = typicalWidth([width]) || W
    const minTrim = 1.5 + 0.75 * typical
    const clean: number[] = []
    // Short edges have no clean middle: keep their center third at least.
    const ring = !loop && u === v && len < 9 * typical
    const trim = loop ? 0 : ring ? 1 : Math.min(minTrim, len * 0.36)
    let a = 0
    let b = n - 1
    while (a < b && cum[a] < trim) a++
    while (b > a && len - cum[b] < trim) b--
    if (!loop && !ring) {
      // Trim further while the cross-section is swollen by the junction.
      const limit = Math.min(trim + 3 * typical + 3, len * 0.44)
      const swollen = (i: number): boolean => width[i] <= 0 || width[i] > typical * 1.2
      while (a < b && cum[a] < limit && swollen(a)) a++
      while (b > a && len - cum[b] < limit && swollen(b)) b--
    }
    for (let i = a; i <= b; i++) clean.push(pts[2 * i], pts[2 * i + 1])
    works.push({ u, v, compId, clean: Float64Array.from(clean), raw: pts, length: len, w: typical, loop, ring, alive: true })
  }
  for (let k = 0; k < input.length; k++) {
    const e = input[k]
    const { pts, width } = measured[k]
    const n = pts.length >> 1
    const span = Math.max(3, Math.round(W))
    // Dots and rings a few strokes across have no meaningful corners.
    const tinyLoop = e.u === e.v && n < 9 * W
    const m = e.pureLoop ? n - 1 : n
    const turns = tinyLoop ? [] : findCorners(pts, e.pureLoop, span, cornerAngle).filter((c) => e.pureLoop || (c >= 3 && c <= n - 4))
    const sharp = turns.map((c) => sidesMeet(pts, c, e.pureLoop, W))
    // The two turns of a narrow U stand or fall together.
    const paired = (i: number, j: number): boolean =>
      j >= 0 && j < turns.length && !sharp[j] && Math.abs(turns[i] - turns[j]) <= 4 * W + 2
    const cuts = turns.filter((_, i) => sharp[i] && !paired(i, i - 1) && !paired(i, i + 1))
    if (cuts.length === 0) {
      addWork(e.u, e.v, e.compId, pts, width, e.pureLoop)
      continue
    }
    const nodeAt = (i: number): number => {
      X.push(pts[2 * i])
      Y.push(pts[2 * i + 1])
      return X.length - 1
    }
    const slice = (a: number, b: number): [Float32Array, Float32Array] => {
      const c = b - a + 1
      const p = new Float32Array(2 * c)
      const w = new Float32Array(c)
      for (let i = 0; i < c; i++) {
        const j = (a + i) % m
        p[2 * i] = pts[2 * j]
        p[2 * i + 1] = pts[2 * j + 1]
        w[i] = width[j]
      }
      return [p, w]
    }
    if (e.pureLoop) {
      const ids = cuts.map((c, i) => {
        if (i > 0) return nodeAt(c)
        X[e.u] = pts[2 * c]
        Y[e.u] = pts[2 * c + 1]
        return e.u
      })
      for (let i = 0; i < cuts.length; i++) {
        const last = i + 1 === cuts.length
        const [p, w] = slice(cuts[i], last ? cuts[0] + m : cuts[i + 1])
        addWork(ids[i], last ? ids[0] : ids[i + 1], e.compId, p, w, false)
      }
    } else {
      let prev = 0
      let prevNode = e.u
      for (let i = 0; i <= cuts.length; i++) {
        const next = i < cuts.length ? cuts[i] : n - 1
        const node = i < cuts.length ? nodeAt(next) : e.v
        addWork(prevNode, node, e.compId, pts.subarray(2 * prev, 2 * next + 2) as Float32Array, width.subarray(prev, next + 1) as Float32Array, false)
        prev = next
        prevNode = node
      }
    }
  }

  // 3. Merge split junctions: contract a short edge when every other stroke
  //    end around it extrapolates to one common point.
  interface End {
    e: number
    atStart: boolean
  }
  const incident: End[][] = X.map(() => [])
  works.forEach((w, e) => {
    if (w.loop) return
    incident[w.u].push({ e, atStart: true })
    incident[w.v].push({ e, atStart: false })
  })
  /** Short edges extrapolate poorly: trust grows with length. */
  const trustOf = (q: End): number => Math.min(1, works[q.e].length / (7 + 4 * works[q.e].w))
  const lineOf = (end: End, x: number, y: number): EndLine | null => endLine(works[end.e], end.atStart, x, y)
  const mergeLen = (ids: End[]): number => 2.5 * Math.max(...ids.map((q) => works[q.e].w)) + 2
  const short = works
    .map((_, e) => e)
    .filter((e) => !works[e].loop && works[e].length <= 100)
    .sort((a, b) => works[a].length - works[b].length || a - b)
  for (const e of short) {
    const { u, v, length } = works[e]
    if (!works[e].alive || u === v || incident[u].length < 2 || incident[v].length < 2) continue
    if (incident[u].length + incident[v].length < 5) continue
    const reach = mergeLen([...incident[u], ...incident[v]])
    if (length > reach) continue
    // Edges parallel to this one collapse with it if tiny, else block the merge.
    const parallel = (q: End): boolean => works[q.e].u + works[q.e].v === u + v && (works[q.e].u === u || works[q.e].u === v)
    const joining = [...incident[u], ...incident[v]].filter(parallel)
    if (joining.some((q) => works[q.e].length > reach)) continue
    const others = [...incident[u], ...incident[v]].filter((q) => !parallel(q))
    const mx = (X[u] + X[v]) / 2
    const my = (Y[u] + Y[v]) / 2
    const lines: EndLine[] = []
    const sure: number[] = []
    // Both sides must vouch for the common point; at most one end may be too
    // short to extrapolate.
    let known = 0
    for (const q of others) {
      const l = lineOf(q, mx, my)
      if (!l) continue
      lines.push(l)
      sure.push(trustOf(q))
      known |= incident[u].includes(q) ? 1 : 2
    }
    if (lines.length < 3 || known !== 3 || others.length - lines.length > 1) continue
    const [px, py] = meet(lines, sure, mx, my, 0.02)
    if (Math.hypot(px - mx, py - my) > length / 2 + reach / 2.5) continue
    if (lines.some((l, i) => lineDist(l, px, py) > (0.3 + 0.1 * reach) / Math.max(0.4, sure[i]))) continue
    for (const q of joining) works[q.e].alive = false
    for (const q of others) {
      if (!incident[v].includes(q)) continue
      if (q.atStart) works[q.e].u = u
      else works[q.e].v = u
    }
    incident[u] = others
    incident[v] = []
    X[u] = px
    Y[u] = py
  }

  // 4. Pair ends that continue each other and solve every node position.
  const mate = new Map<number, End>()
  const key = (q: End): number => q.e * 2 + (q.atStart ? 0 : 1)
  /** Extrapolated line of every stroke end that stops at its node. */
  const stopLine = new Map<number, EndLine>()
  const maxCos = -Math.cos((throughAngle * Math.PI) / 180)
  for (let id = 0; id < incident.length; id++) {
    const list = incident[id]
    if (list.length === 0) continue
    const ox = X[id]
    const oy = Y[id]
    const lines = list.map((q): EndLine => {
      const l = lineOf(q, ox, oy)
      if (l) return l
      // Too short to extrapolate: aim at the edge's own middle.
      const w = works[q.e]
      const c = w.clean.length >= 2 ? w.clean : w.raw
      const mid = (c.length >> 2) * 2
      const dx = c[mid] - ox
      const dy = c[mid + 1] - oy
      const d = Math.hypot(dx, dy) || 1
      return { x: ox, y: oy, dx: dx / d, dy: dy / d }
    })
    const solid = list.map((q) => works[q.e].clean.length >= 6 && !works[q.e].ring)
    const trust = list.map(trustOf)
    // Never drag a node far relative to the edges it anchors.
    const maxMove = Math.min(1.5 * Math.max(...list.map((q) => works[q.e].w)) + 2, 0.5 + 0.3 * Math.min(...list.map((q) => works[q.e].length)))
    const pairs: [number, number, number][] = []
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (works[list[i].e].ring || works[list[j].e].ring) continue
        const c = lines[i].dx * lines[j].dx + lines[i].dy * lines[j].dy
        if (c <= maxCos) pairs.push([c, i, j])
      }
    }
    pairs.sort((a, b) => a[0] - b[0])
    const used = new Uint8Array(list.length)
    const solve: EndLine[] = []
    const weight: number[] = []
    for (const [, i, j] of pairs) {
      if (used[i] || used[j]) continue
      used[i] = used[j] = 1
      mate.set(key(list[i]), list[j])
      mate.set(key(list[j]), list[i])
      // Interpolate across the junction from the clean points on both sides.
      let dx = lines[i].dx - lines[j].dx
      let dy = lines[i].dy - lines[j].dy
      const d = Math.hypot(dx, dy) || 1
      dx /= d
      dy /= d
      const q = [...endPoints(works[list[i].e], list[i].atStart, Math.max(8, 2 * works[list[i].e].w)), ...endPoints(works[list[j].e], list[j].atStart, Math.max(8, 2 * works[list[j].e].w))]
      if (q.length < 8 || !solid[i] || !solid[j]) {
        for (const h of [i, j]) {
          if (!solid[h]) continue
          solve.push(lines[h])
          weight.push(trust[h])
        }
        continue
      }
      const xs: number[] = []
      const ys: number[] = []
      for (let k = 0; k < q.length; k += 2) {
        xs.push((q[k] - ox) * dx + (q[k + 1] - oy) * dy)
        ys.push(-(q[k] - ox) * dy + (q[k + 1] - oy) * dx)
      }
      const [a, b] = fitPoly(xs, ys, true)
      const l = Math.hypot(1, b)
      solve.push({ x: ox - a * dy, y: oy + a * dx, dx: (dx - b * dy) / l, dy: (dy + b * dx) / l })
      weight.push(4 * Math.min(trust[i], trust[j]))
    }
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue
      if (!solid[i]) continue
      stopLine.set(key(list[i]), lines[i])
      solve.push(lines[i])
      weight.push(trust[i])
    }
    let [px, py] = meet(solve, weight, ox, oy, 0.02 + 0.3 * (1 - Math.min(...trust)))
    const move = Math.hypot(px - ox, py - oy)
    if (move > maxMove) {
      px = ox + ((px - ox) * maxMove) / move
      py = oy + ((py - oy) * maxMove) / move
    }
    X[id] = px
    Y[id] = py
  }

  // 5. Chain edges into strokes and fit each stroke as one curve.
  const pieces: (number[] | null)[] = works.map(() => null)
  /** Fitted through-strokes at each node: point + direction. */
  const onNode: EndLine[][] = X.map(() => [])
  const done = new Uint8Array(works.length)

  const fitStroke = (chain: End[], cyclic: boolean): void => {
    const startOf = (q: End): number => (q.atStart ? works[q.e].u : works[q.e].v)
    const endOf = (q: End): number => (q.atStart ? works[q.e].v : works[q.e].u)
    const first = startOf(chain[0])
    const final = endOf(chain[chain.length - 1])
    // A stroke ends where its own line passes the node; the small sideways
    // offset to the node is eased in later instead of hooking the curve.
    const stop = (q: End, id: number): [number, number] => {
      const l = cyclic ? undefined : stopLine.get(key(q))
      if (!l) return [X[id], Y[id]]
      const t = (X[id] - l.x) * l.dx + (Y[id] - l.y) * l.dy
      return [l.x + t * l.dx, l.y + t * l.dy]
    }
    const data: number[] = stop(chain[0], first)
    const nodes: number[] = [first] // node ids along the stroke
    const at: number[] = [0] // data index at each node
    const soft: boolean[] = [false] // samples possibly bent by a junction
    for (const q of chain) {
      const c = works[q.e].clean
      const n = c.length >> 1
      const a = startOf(q)
      const b = endOf(q)
      const vx = X[b] - X[a]
      const vy = Y[b] - Y[a]
      const l = Math.hypot(vx, vy)
      let kept = 0
      for (let k = 0; k < n; k++) {
        const i = q.atStart ? k : n - 1 - k
        const x = c[2 * i]
        const y = c[2 * i + 1]
        // A solved node may lie past the first clean points; never backtrack.
        if (l > 4 && (((x - X[a]) * vx + (y - Y[a]) * vy) / l < -0.5 || ((X[b] - x) * vx + (Y[b] - y) * vy) / l < -0.5) && Math.min(Math.hypot(x - X[a], y - Y[a]), Math.hypot(x - X[b], y - Y[b])) < 2 * works[q.e].w + 4) continue
        if (Math.hypot(x - X[a], y - Y[a]) < 1 || Math.hypot(x - X[b], y - Y[b]) < 1) continue
        data.push(x, y)
        soft.push(Math.min(k, n - 1 - k) < works[q.e].w + 1 + Math.max(0, works[q.e].w - 4) && n > 8 * works[q.e].w + 8)
        kept++
      }
      nodes.push(b)
      // Through nodes are located on the fitted curve afterwards; they only
      // act as data where nothing better exists.
      if (q === chain[chain.length - 1]) data.push(...stop({ e: q.e, atStart: !q.atStart }, final))
      else if (kept < 3) data.push(X[b], Y[b])
      while (soft.length < data.length >> 1) soft.push(false)
      at.push((data.length >> 1) - 1)
    }
    const width = median(chain.map((q) => works[q.e].w))
    const tol = tolerance * Math.max(1, Math.min(3, width / 4))
    const smooth = smoothStroke(data, cyclic, Math.max(2, width / 3), soft, 0.4 * Math.max(1, width / 4))
    const [t1, t2] = cyclic ? seamTangent(smooth) : [null, null]
    const curve = fitCurve(smooth, tol, t1, t2)
    const index = locate(curve, data, nodes.map((id) => [X[id], Y[id]]), at, 8 + 2 * width)
    for (let i = 0; i < chain.length; i++) {
      const piece = curve.slice(2 * index[i], 2 * index[i + 1] + 2)
      if (!chain[i].atStart) reversePoints(piece)
      pieces[chain[i].e] = piece
    }
    const last = (curve.length >> 1) - 1
    for (let i = cyclic ? 0 : 1; i < chain.length; i++) {
      const at = index[i]
      const a = Math.max(0, at - 1)
      const b = Math.min(last, at + 1)
      const dx = curve[2 * b] - curve[2 * a]
      const dy = curve[2 * b + 1] - curve[2 * a + 1]
      const l = Math.hypot(dx, dy) || 1
      onNode[startOf(chain[i])].push({ x: curve[2 * at], y: curve[2 * at + 1], dx: dx / l, dy: dy / l })
    }
  }

  const walk = (first: End): void => {
    const chain: End[] = []
    let q: End | undefined = first
    let cyclic = false
    while (q && !done[q.e]) {
      done[q.e] = 1
      chain.push(q)
      q = mate.get(key({ e: q.e, atStart: !q.atStart }))
      if (q && q.e === first.e && q.atStart === first.atStart) cyclic = true
    }
    fitStroke(chain, cyclic)
  }
  for (let e = 0; e < works.length; e++) {
    const w = works[e]
    if (!w.alive || done[e]) continue
    if (w.loop) {
      done[e] = 1
      const data = Array.from(w.clean)
      // Re-close exactly on the measured anchor.
      data[data.length - 2] = data[0]
      data[data.length - 1] = data[1]
      const smooth = smoothStroke(data, true, Math.max(2, w.w / 3))
      const [t1, t2] = seamTangent(smooth)
      const pts = fitCurve(smooth, tolerance, t1, t2)
      pieces[e] = pts
      X[w.u] = pts[0]
      Y[w.u] = pts[1]
      continue
    }
    if (!mate.has(key({ e, atStart: true }))) walk({ e, atStart: true })
    else if (!mate.has(key({ e, atStart: false }))) walk({ e, atStart: false })
  }
  for (let e = 0; e < works.length; e++) {
    if (works[e].alive && !done[e]) walk({ e, atStart: true })
  }

  // 6. Settle nodes on the fitted strokes, then close the remaining sub-pixel
  //    gaps by easing each edge end onto its node.
  for (let id = 0; id < X.length; id++) {
    const lines = onNode[id]
    if (lines.length === 0) continue
    let mx = 0
    let my = 0
    for (const l of lines) {
      mx += l.x / lines.length
      my += l.y / lines.length
    }
    if (lines.length > 1) {
      const [px, py] = meet(lines, lines.map(() => 1), mx, my, 0.02)
      const d = Math.hypot(px - mx, py - my)
      const k = d > 1.5 ? 1.5 / d : 1
      mx += (px - mx) * k
      my += (py - my) * k
    }
    X[id] = mx
    Y[id] = my
  }

  const edges: StrokeGraph['edges'] = []
  for (let e = 0; e < works.length; e++) {
    const piece = pieces[e]
    const w = works[e]
    if (!w.alive || !piece) continue
    let pts = easeEnds(piece, X[w.u], Y[w.u], X[w.v], Y[w.v])
    // A stub no longer than a few strokes carries no shape of its own.
    if (w.u !== w.v && w.length < 6 + 2 * w.w && totalTurn(pts) > 1.2) {
      pts = Float32Array.of(X[w.u], Y[w.u], X[w.v], Y[w.v])
    }
    edges.push({ u: w.u, v: w.v, compId: w.compId, pts })
  }
  return { nodesX: X, nodesY: Y, edges }
}

/** Sum of absolute turning (rad) along a polyline. */
function totalTurn(p: ArrayLike<number>): number {
  let sum = 0
  for (let i = 4; i < p.length; i += 2) {
    const ax = p[i - 2] - p[i - 4]
    const ay = p[i - 1] - p[i - 3]
    const bx = p[i] - p[i - 2]
    const by = p[i + 1] - p[i - 1]
    sum += Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by))
  }
  return sum
}

function reversePoints(p: number[]): void {
  for (let i = 0, j = p.length - 2; i < j; i += 2, j -= 2) {
    const x = p[i]
    const y = p[i + 1]
    p[i] = p[j]
    p[i + 1] = p[j + 1]
    p[j] = x
    p[j + 1] = y
  }
}

/** Shared tangent where a closed point list (last == first) meets itself. */
function seamTangent(d: number[]): [[number, number], [number, number]] {
  const n = d.length >> 1
  const at = (i: number): [number, number] => {
    const j = (((i % (n - 1)) + (n - 1)) % (n - 1)) * 2
    return [d[j], d[j + 1]]
  }
  const r = Math.min(4, Math.max(1, (n - 1) >> 2))
  const [ax, ay] = at(-r)
  const [bx, by] = at(r)
  const l = Math.hypot(bx - ax, by - ay) || 1
  const t: [number, number] = [(bx - ax) / l, (by - ay) / l]
  return [t, [-t[0], -t[1]]]
}

/**
 * Fit data with a smooth curve and flatten it. Data within `tolerance` of its chord becomes
 * an exactly straight line.
 */
function fitCurve(
  data: number[],
  tolerance: number,
  t1: [number, number] | null,
  t2: [number, number] | null,
): number[] {
  const n = data.length >> 1
  const x0 = data[0]
  const y0 = data[1]
  const x1 = data[2 * n - 2]
  const y1 = data[2 * n - 1]
  const chord = Math.hypot(x1 - x0, y1 - y0)
  let straight = chord > 1e-6
  if (straight) {
    const nx = -(y1 - y0) / chord
    const ny = (x1 - x0) / chord
    // Most points hug the chord; the few that don't are junction residue.
    let off = 0
    for (let i = 1; i < n - 1 && straight; i++) {
      const dx = data[2 * i] - x0
      const dy = data[2 * i + 1] - y0
      const along = (dx * ny - dy * nx) / chord
      const d = Math.abs(dx * nx + dy * ny)
      if (d > 0.7 * tolerance) off++
      if (d > (chord > 40 ? 2 : 1.2) * tolerance || along < -0.02 || along > 1.02) straight = false
    }
    if (off > 0.1 * n) straight = false
  }
  if (!straight && n >= 3) return sampleCubics(fitCubics(data, tolerance, t1, t2), STEP)
  const pts: number[] = []
  const k = Math.max(1, Math.ceil(chord / STEP))
  for (let i = 0; i <= k; i++) pts.push(x0 + ((x1 - x0) * i) / k, y0 + ((y1 - y0) * i) / k)
  return pts
}

/**
 * Curve vertex nearest each node (in stroke order), searched only within
 * `slack` px of the node's arc-length position in the data.
 */
function locate(pts: number[], data: number[], nodes: [number, number][], at: number[], slack: number): number[] {
  const m = pts.length >> 1
  const total = chainLength(data) || 1
  const step = chainLength(pts) / Math.max(1, m - 1) || 1
  const index = [0]
  let s = 0
  let di = 0
  for (let k = 1; k < nodes.length - 1; k++) {
    for (; di < at[k]; di++) s += Math.hypot(data[2 * di + 2] - data[2 * di], data[2 * di + 3] - data[2 * di + 1])
    const mid = Math.round((s / total) * (m - 1))
    const w = Math.ceil(slack / step)
    const lo = Math.max(index[k - 1], mid - w)
    const hi = Math.min(m - 1, mid + w)
    let best = Math.max(index[k - 1], Math.min(mid, m - 1))
    let bestD = Infinity
    for (let j = lo; j <= hi; j++) {
      const d = Math.hypot(pts[2 * j] - nodes[k][0], pts[2 * j + 1] - nodes[k][1])
      if (d < bestD) {
        bestD = d
        best = j
      }
    }
    index.push(best)
  }
  index.push(m - 1)
  return index
}

/**
 * Smoothing spline along arc length, resampled at ~1px: minimizes squared
 * distance to the data plus bandwidth^4 * |p''|^2. Removes pixel-scale wobble
 * without shrinking curves, and bridges the gaps left at junctions with the
 * least bending. Samples flagged `soft` (next to a junction) are down-weighted
 * when they disagree with the curve by more than ~`outlier` px. Closed data (last == first) is
 * treated cyclically.
 */
export function smoothStroke(d: number[], closed: boolean, bandwidth = 2, soft?: boolean[], outlier = 0.4): number[] {
  const n = d.length >> 1
  if (n < 4) return d
  const s = new Float64Array(n)
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(d[2 * i] - d[2 * i - 2], d[2 * i + 1] - d[2 * i - 1])
  const total = s[n - 1]
  if (total < 4) return d
  const count = Math.max(4, Math.round(total)) // grid cells over the stroke
  const h = Math.min(bandwidth, Math.max(0.75, total / 12)) * (count / total)
  const lambda = h ** 4

  // Closed curves are unrolled past both ends, then cut back.
  const pad = closed ? Math.min(count, Math.ceil(10 * h)) : 0
  const g = count + 1 + 2 * pad
  const cell: number[] = []
  const frac: number[] = []
  const src: number[] = []
  const add = (i: number, wrap: number): void => {
    const u = (s[i] / total + wrap) * count + pad
    if (u < 0 || u > g - 1) return
    const c = Math.min(g - 2, Math.floor(u))
    cell.push(c)
    frac.push(u - c)
    src.push(i)
  }
  if (closed) for (let wrap = -1; wrap <= 1; wrap++) for (let i = 0; i < n - 1; i++) add(i, wrap)
  else for (let i = 0; i < n; i++) add(i, 0)

  const m = cell.length
  const weight = new Float64Array(m).fill(1)
  // Start soft samples low, so the first pass follows the trusted ones.
  if (soft) for (let k = 0; k < m; k++) if (soft[src[k]]) weight[k] = 0.25
  const passes = soft ? 3 : 1
  const a0 = new Float64Array(g)
  const a1 = new Float64Array(g)
  const a2 = new Float64Array(g)
  const x = new Float64Array(g)
  const y = new Float64Array(g)
  for (let pass = 0; pass < passes; pass++) {
    a0.fill(1e-9)
    a1.fill(0)
    a2.fill(0)
    x.fill(0)
    y.fill(0)
    for (let k = 0; k < m; k++) {
      const c = cell[k]
      const f = frac[k]
      const e = 1 - f
      const w = weight[k]
      const px = d[2 * src[k]]
      const py = d[2 * src[k] + 1]
      a0[c] += w * e * e
      a1[c] += w * e * f
      a0[c + 1] += w * f * f
      x[c] += w * e * px
      y[c] += w * e * py
      x[c + 1] += w * f * px
      y[c + 1] += w * f * py
    }
    for (let i = 0; i + 2 < g; i++) {
      a0[i] += lambda
      a0[i + 1] += 4 * lambda
      a0[i + 2] += lambda
      a1[i] -= 2 * lambda
      a1[i + 1] -= 2 * lambda
      a2[i] += lambda
    }
    // Symmetric pentadiagonal LDL^T solve, in place.
    for (let i = 0; i < g; i++) {
      const l1 = a1[i] / a0[i]
      const l2 = a2[i] / a0[i]
      if (i + 1 < g) {
        a0[i + 1] -= l1 * a1[i]
        a1[i + 1] -= l1 * a2[i]
        x[i + 1] -= l1 * x[i]
        y[i + 1] -= l1 * y[i]
      }
      if (i + 2 < g) {
        a0[i + 2] -= l2 * a2[i]
        x[i + 2] -= l2 * x[i]
        y[i + 2] -= l2 * y[i]
      }
      x[i] /= a0[i]
      y[i] /= a0[i]
      a1[i] = l1
      a2[i] = l2
    }
    for (let i = g - 2; i >= 0; i--) {
      x[i] -= a1[i] * x[i + 1] + (i + 2 < g ? a2[i] * x[i + 2] : 0)
      y[i] -= a1[i] * y[i + 1] + (i + 2 < g ? a2[i] * y[i + 2] : 0)
    }
    if (!soft || pass === passes - 1) break
    for (let k = 0; k < m; k++) {
      if (!soft[src[k]]) continue
      const c = cell[k]
      const f = frac[k]
      const rx = x[c] + (x[c + 1] - x[c]) * f - d[2 * src[k]]
      const ry = y[c] + (y[c + 1] - y[c]) * f - d[2 * src[k] + 1]
      const q = 1 + (rx * rx + ry * ry) / (outlier * outlier)
      weight[k] = 1 / (q * q)
    }
  }
  const out: number[] = []
  for (let i = pad; i <= pad + count; i++) out.push(x[i], y[i])
  if (closed) {
    out[2 * count] = out[0]
    out[2 * count + 1] = out[1]
  }
  return out
}

/**
 * True when the two sides of a corner candidate actually converge on it. The
 * rounded end of a narrow U turns as sharply, but its sides run parallel.
 */
function sidesMeet(p: Float32Array, c: number, closed: boolean, width: number): boolean {
  const n = p.length >> 1
  const m = closed ? n - 1 : n
  const near = Math.max(3, Math.round(width))
  const far = near + Math.max(6, Math.round(1.5 * width))
  const at = (i: number): [number, number] | null => {
    if (!closed && (i < 0 || i >= n)) return null
    const j = ((i % m) + m) % m
    return [p[2 * j], p[2 * j + 1]]
  }
  const a0 = at(c - near)
  const a1 = at(c - far)
  const b0 = at(c + near)
  const b1 = at(c + far)
  if (!a0 || !a1 || !b0 || !b1) return true
  const ux = a0[0] - a1[0]
  const uy = a0[1] - a1[1]
  const vx = b0[0] - b1[0]
  const vy = b0[1] - b1[1]
  const det = ux * vy - uy * vx
  if (Math.abs(det) < 1e-6) return false
  const t = ((b0[0] - a0[0]) * vy - (b0[1] - a0[1]) * vx) / det
  const x = a0[0] + t * ux
  const y = a0[1] + t * uy
  return t > -0.5 && Math.hypot(x - p[2 * c], y - p[2 * c + 1]) < 2 + 1.2 * width
}

/** Drop vertices that overshoot the node at (x, y) near the start of `p`. */
function trimStart(p: number[], x: number, y: number): number[] {
  const n = p.length >> 1
  let best = 0
  let bestD = Math.hypot(p[0] - x, p[1] - y)
  const reach = Math.min(2 * bestD, 0.3 * chainLength(p))
  let s = 0
  for (let i = 1; i < n - 1; i++) {
    s += Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1])
    if (s > reach) break
    const d = Math.hypot(p[2 * i] - x, p[2 * i + 1] - y)
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return best > 0 ? p.slice(2 * best) : p
}

/** Move both ends exactly onto their nodes, fading the shift out along the edge. */
function easeEnds(piece: number[], ux: number, uy: number, vx: number, vy: number): Float32Array {
  if (piece.length < 4) return Float32Array.of(ux, uy, vx, vy)
  let p = trimStart(piece, ux, uy)
  reversePoints(p)
  p = trimStart(p, vx, vy)
  reversePoints(p)
  const n = p.length >> 1
  const len = Math.max(1e-6, chainLength(p))
  const dx0 = ux - p[0]
  const dy0 = uy - p[1]
  const dx1 = vx - p[2 * n - 2]
  const dy1 = vy - p[2 * n - 1]
  const ease = (s: number, shift: number): number => {
    const t = Math.max(0, 1 - s / Math.min(len, Math.max(12, 8 * shift)))
    return t * t * (3 - 2 * t)
  }
  const d0 = Math.hypot(dx0, dy0)
  const d1 = Math.hypot(dx1, dy1)
  const out = new Float32Array(2 * n)
  let s = 0
  for (let i = 0; i < n; i++) {
    if (i > 0) s += Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1])
    const a = ease(s, d0)
    const b = ease(len - s, d1)
    out[2 * i] = p[2 * i] + dx0 * a + dx1 * b
    out[2 * i + 1] = p[2 * i + 1] + dy0 * a + dy1 * b
  }
  out[0] = ux
  out[1] = uy
  out[2 * n - 2] = vx
  out[2 * n - 1] = vy
  return out
}
