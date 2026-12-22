/**
 * Even sampling along an SVG path without the browser. `getPointAtLength` walks
 * the path from its start on every call, so a detailed path would cost samples x
 * segments; here the path becomes one list of vertices that is walked once.
 */

/** Largest distance between a curve and its vertices' chords, px. */
const TOLERANCE = 0.01
const MAX_STEPS = 512

interface Control {
  x: number
  y: number
  of: 'C' | 'Q'
}

/**
 * Vertices of one absolute subpath, as `splitSvgPathData` writes it, closing line
 * included. `scale`: px per path unit.
 */
export function flattenPath(d: string, scale: number): number[] {
  const out: number[] = []
  let [x, y, startX, startY] = [0, 0, 0, 0]
  // Last control point: S mirrors it after C, T after Q.
  let control: Control | null = null

  const to = (nx: number, ny: number): void => {
    out.push(nx, ny)
    ;[x, y] = [nx, ny]
  }
  const mirrored = (of: 'C' | 'Q'): [number, number] =>
    control?.of === of ? [2 * x - control.x, 2 * y - control.y] : [x, y]
  const steps = (n: number): number => Math.min(MAX_STEPS, Math.max(1, Math.ceil(n)))

  const cubicTo = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void => {
    const [x0, y0] = [x, y]
    const bend = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3))
    const n = steps(Math.sqrt((0.75 * bend * scale) / TOLERANCE))
    for (let i = 1; i < n; i++) {
      const t = i / n
      const u = 1 - t
      const [a, b, c, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
      out.push(a * x0 + b * x1 + c * x2 + e * x3, a * y0 + b * y1 + c * y2 + e * y3)
    }
    to(x3, y3)
  }

  const arcTo = (rx: number, ry: number, degrees: number, large: boolean, sweep: boolean, nx: number, ny: number): void => {
    ;[rx, ry] = [Math.abs(rx), Math.abs(ry)]
    if (!rx || !ry || (nx === x && ny === y)) {
      to(nx, ny)
      return
    }
    // Endpoint to center form, SVG spec appendix B.2.4.
    const cos = Math.cos((degrees * Math.PI) / 180)
    const sin = Math.sin((degrees * Math.PI) / 180)
    const px = (cos * (x - nx) + sin * (y - ny)) / 2
    const py = (-sin * (x - nx) + cos * (y - ny)) / 2
    const grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2))
    rx *= grow
    ry *= grow
    const q = (rx * py) ** 2 + (ry * px) ** 2
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - q) / q))
    const [ux, uy] = [(k * rx * py) / ry, (-k * ry * px) / rx]
    const cx = cos * ux - sin * uy + (x + nx) / 2
    const cy = sin * ux + cos * uy + (y + ny) / 2
    const from = Math.atan2((py - uy) / ry, (px - ux) / rx)
    let turn = Math.atan2((-py - uy) / ry, (-px - ux) / rx) - from
    if (sweep && turn < 0) turn += 2 * Math.PI
    if (!sweep && turn > 0) turn -= 2 * Math.PI
    const n = steps(Math.abs(turn) * Math.sqrt((Math.max(rx, ry) * scale) / (8 * TOLERANCE)))
    for (let i = 1; i < n; i++) {
      const a = from + (turn * i) / n
      const [ex, ey] = [rx * Math.cos(a), ry * Math.sin(a)]
      out.push(cx + cos * ex - sin * ey, cy + sin * ex + cos * ey)
    }
    to(nx, ny)
  }

  for (const [, command, args] of d.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const v = args.split(/[\s,]+/).filter(Boolean).map(Number)
    let next: Control | null = null
    if (command === 'M') {
      to(v[0], v[1])
      ;[startX, startY] = [x, y]
    } else if (command === 'L') to(v[0], v[1])
    else if (command === 'H') to(v[0], y)
    else if (command === 'V') to(x, v[0])
    else if (command === 'Z') to(startX, startY)
    else if (command === 'C' || command === 'S') {
      const [x1, y1] = command === 'S' ? mirrored('C') : [v[0], v[1]]
      const [x2, y2, nx, ny] = v.slice(-4)
      cubicTo(x1, y1, x2, y2, nx, ny)
      next = { x: x2, y: y2, of: 'C' }
    } else if (command === 'Q' || command === 'T') {
      const [qx, qy] = command === 'T' ? mirrored('Q') : [v[0], v[1]]
      const [nx, ny] = v.slice(-2)
      cubicTo(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), nx + (2 / 3) * (qx - nx), ny + (2 / 3) * (qy - ny), nx, ny)
      next = { x: qx, y: qy, of: 'Q' }
    } else if (command === 'A') arcTo(v[0], v[1], v[2], v[3] === 1, v[4] === 1, v[5], v[6])
    control = next
  }
  return out
}

export interface PathSampler {
  length: number
  /** Point at a distance from the start. Distances must not decrease between calls. */
  at(distance: number): { x: number; y: number }
}

/** Sampler along straight lines through interleaved x,y vertices. */
export function polylineSampler(points: ArrayLike<number>): PathSampler {
  const n = points.length >> 1
  const ends = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    ends[i] = ends[i - 1] + Math.hypot(points[2 * i] - points[2 * i - 2], points[2 * i + 1] - points[2 * i - 1])
  }
  let i = 1
  return {
    length: n ? ends[n - 1] : 0,
    at(distance) {
      while (i < n - 1 && distance > ends[i]) i++
      const span = ends[i] - ends[i - 1]
      const t = span > 0 ? Math.min(1, Math.max(0, (distance - ends[i - 1]) / span)) : 0
      const [x0, y0, x1, y1] = [points[2 * i - 2], points[2 * i - 1], points[2 * i], points[2 * i + 1]]
      return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t }
    },
  }
}
