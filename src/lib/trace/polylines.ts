export interface Polyline {
  /** Interleaved [x0, y0, x1, y1, ...] in source pixel coordinates (x+0.5, y+0.5). */
  points: Float32Array
  /** Number of vertices = points.length / 2. */
  n: number
  /** True when the polyline forms a closed loop (last vertex connects back to first). */
  closed: boolean
  /** Arc length in source pixels. */
  length: number
}

export interface PolylineExtractionResult {
  polylines: Polyline[]
  rawCount: number
  droppedCount: number
}

// 8-connected neighbor offsets in clockwise order starting at N
const DX = [0, 1, 1, 1, 0, -1, -1, -1]
const DY = [-1, -1, 0, 1, 1, 1, 0, -1]
const OPP = [4, 5, 6, 7, 0, 1, 2, 3]

interface RawChain {
  id: number
  /** Pixel indices (y * width + x) along the chain. */
  pixels: number[]
  closed: boolean
  length: number
  alive: boolean
}

function chainLengthFromPixels(
  pixels: number[],
  width: number,
  closed: boolean,
): number {
  const m = pixels.length
  if (m < 2) return 0
  let len = 0
  for (let i = 1; i < m; i++) {
    const a = pixels[i - 1]
    const b = pixels[i]
    const ax = a % width
    const ay = (a - ax) / width
    const bx = b % width
    const by = (b - bx) / width
    len += Math.hypot(bx - ax, by - ay)
  }
  if (closed) {
    const a = pixels[m - 1]
    const b = pixels[0]
    const ax = a % width
    const ay = (a - ax) / width
    const bx = b % width
    const by = (b - bx) / width
    len += Math.hypot(bx - ax, by - ay)
  }
  return len
}

function polylineArcLength(pts: Float32Array, closed: boolean): number {
  const n = pts.length >> 1
  if (n < 2) return 0
  let len = 0
  for (let i = 1; i < n; i++) {
    const dx = pts[2 * i] - pts[2 * (i - 1)]
    const dy = pts[2 * i + 1] - pts[2 * (i - 1) + 1]
    len += Math.hypot(dx, dy)
  }
  if (closed) {
    const dx = pts[0] - pts[2 * (n - 1)]
    const dy = pts[1] - pts[2 * (n - 1) + 1]
    len += Math.hypot(dx, dy)
  }
  return len
}

function perpDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax
  const vy = by - ay
  const lenSq = vx * vx + vy * vy
  if (lenSq <= 1e-12) {
    const dx = px - ax
    const dy = py - ay
    return dx * dx + dy * dy
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const cx = ax + t * vx
  const cy = ay + t * vy
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy
}

/** Iterative Douglas-Peucker simplification for an open polyline. */
function simplifyOpen(pts: Float32Array, epsilon: number): Float32Array {
  const n = pts.length >> 1
  if (n <= 2 || epsilon <= 0) return pts

  const epsSq = epsilon * epsilon
  const keep = new Uint8Array(n)
  keep[0] = 1
  keep[n - 1] = 1

  const stackStart: number[] = [0]
  const stackEnd: number[] = [n - 1]

  while (stackStart.length > 0) {
    const s = stackStart.pop()!
    const e = stackEnd.pop()!
    if (e - s <= 1) continue

    const ax = pts[2 * s]
    const ay = pts[2 * s + 1]
    const bx = pts[2 * e]
    const by = pts[2 * e + 1]

    let maxD2 = -1
    let maxIdx = -1
    for (let i = s + 1; i < e; i++) {
      const d2 = perpDistSq(pts[2 * i], pts[2 * i + 1], ax, ay, bx, by)
      if (d2 > maxD2) {
        maxD2 = d2
        maxIdx = i
      }
    }

    if (maxD2 > epsSq && maxIdx !== -1) {
      keep[maxIdx] = 1
      stackStart.push(s, maxIdx)
      stackEnd.push(maxIdx, e)
    }
  }

  let count = 0
  for (let i = 0; i < n; i++) if (keep[i]) count++
  const out = new Float32Array(count * 2)
  let o = 0
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      out[o++] = pts[2 * i]
      out[o++] = pts[2 * i + 1]
    }
  }
  return out
}

/** Douglas-Peucker for a closed loop (splits at farthest vertex pair first). */
function simplifyClosed(pts: Float32Array, epsilon: number): Float32Array {
  const n = pts.length >> 1
  if (n <= 4 || epsilon <= 0) return pts

  // Pick vertex farthest from vertex 0, then vertex farthest from that
  const x0 = pts[0]
  const y0 = pts[1]
  let a = 0
  let bestD2 = -1
  for (let i = 1; i < n; i++) {
    const dx = pts[2 * i] - x0
    const dy = pts[2 * i + 1] - y0
    const d2 = dx * dx + dy * dy
    if (d2 > bestD2) {
      bestD2 = d2
      a = i
    }
  }

  const xa = pts[2 * a]
  const ya = pts[2 * a + 1]
  let b = 0
  bestD2 = -1
  for (let i = 0; i < n; i++) {
    const dx = pts[2 * i] - xa
    const dy = pts[2 * i + 1] - ya
    const d2 = dx * dx + dy * dy
    if (d2 > bestD2) {
      bestD2 = d2
      b = i
    }
  }

  if (a === b) return pts
  if (a > b) {
    const tmp = a
    a = b
    b = tmp
  }

  // Half 1: a .. b
  const len1 = b - a + 1
  const half1 = new Float32Array(len1 * 2)
  for (let i = 0; i < len1; i++) {
    const idx = a + i
    half1[2 * i] = pts[2 * idx]
    half1[2 * i + 1] = pts[2 * idx + 1]
  }
  const s1 = simplifyOpen(half1, epsilon)

  // Half 2: b .. n-1, 0 .. a
  const len2 = n - b + a + 1
  const half2 = new Float32Array(len2 * 2)
  for (let i = 0; i < len2; i++) {
    const idx = (b + i) % n
    half2[2 * i] = pts[2 * idx]
    half2[2 * i + 1] = pts[2 * idx + 1]
  }
  const s2 = simplifyOpen(half2, epsilon)

  const n1 = s1.length >> 1
  const n2 = s2.length >> 1
  // Combine without duplicating shared split vertices a and b
  const total = n1 - 1 + (n2 - 1)
  if (total < 3) return pts

  const out = new Float32Array(total * 2)
  let o = 0
  for (let i = 0; i < n1 - 1; i++) {
    out[o++] = s1[2 * i]
    out[o++] = s1[2 * i + 1]
  }
  for (let i = 0; i < n2 - 1; i++) {
    out[o++] = s2[2 * i]
    out[o++] = s2[2 * i + 1]
  }
  return out
}

/**
 * Extract 1-px polylines from a binary skeleton mask by walking its 8-neighbor
 * graph from endpoints and junctions, then capturing remaining closed loops.
 * Performs terminal spur pruning, 2-way junction healing, minLength filtering,
 * and gentle sub-pixel Douglas-Peucker simplification.
 */
export function extractPolylines(
  skeleton: Uint8Array,
  width: number,
  height: number,
  minLength: number,
  simplifyEpsilon = 0.4,
): PolylineExtractionResult {
  const n = width * height
  if (n === 0) return { polylines: [], rawCount: 0, droppedCount: 0 }

  // 1. Compute 8-neighbor degree for each foreground pixel
  const deg = new Uint8Array(n)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const idx = row + x
      if (skeleton[idx] === 0) continue
      let d = 0
      for (let dir = 0; dir < 8; dir++) {
        const nx = x + DX[dir]
        const ny = y + DY[dir]
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          if (skeleton[ny * width + nx] !== 0) d++
        }
      }
      deg[idx] = d
    }
  }

  // 2. Track visited undirected edges via an 8-bit direction mask per pixel
  const edgeVisited = new Uint8Array(n)
  const chains: RawChain[] = []

  const walkEdge = (startIdx: number, startDir: number, allowLoop: boolean): RawChain => {
    const pixels: number[] = [startIdx]
    let curr = startIdx
    let dir = startDir

    while (true) {
      const cx = curr % width
      const cy = (curr - cx) / width
      const nx = cx + DX[dir]
      const ny = cy + DY[dir]
      const next = ny * width + nx

      edgeVisited[curr] |= 1 << dir
      edgeVisited[next] |= 1 << OPP[dir]

      if (allowLoop && next === startIdx) {
        return {
          id: chains.length,
          pixels,
          closed: true,
          length: chainLengthFromPixels(pixels, width, true),
          alive: true,
        }
      }

      pixels.push(next)
      curr = next

      // Stop at endpoints or junctions
      if (deg[curr] !== 2) break

      // Find the sole remaining unvisited outgoing edge
      const x = curr % width
      const y = (curr - x) / width
      let nextDir = -1
      for (let d = 0; d < 8; d++) {
        if ((edgeVisited[curr] & (1 << d)) !== 0) continue
        const tx = x + DX[d]
        const ty = y + DY[d]
        if (tx >= 0 && tx < width && ty >= 0 && ty < height) {
          if (skeleton[ty * width + tx] !== 0) {
            nextDir = d
            break
          }
        }
      }
      if (nextDir === -1) break
      dir = nextDir
    }

    return {
      id: chains.length,
      pixels,
      closed: false,
      length: chainLengthFromPixels(pixels, width, false),
      alive: true,
    }
  }

  // Pass A: walk from all endpoints (deg === 1) and junctions (deg >= 3)
  for (let idx = 0; idx < n; idx++) {
    const d = deg[idx]
    if (d !== 1 && d < 3) continue
    const x = idx % width
    const y = (idx - x) / width
    for (let dir = 0; dir < 8; dir++) {
      if ((edgeVisited[idx] & (1 << dir)) !== 0) continue
      const nx = x + DX[dir]
      const ny = y + DY[dir]
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
      if (skeleton[ny * width + nx] === 0) continue
      chains.push(walkEdge(idx, dir, false))
    }
  }

  // Pass B: walk remaining unvisited edges (pure closed loops where all deg === 2)
  for (let idx = 0; idx < n; idx++) {
    if (deg[idx] !== 2) continue
    const x = idx % width
    const y = (idx - x) / width
    for (let dir = 0; dir < 8; dir++) {
      if ((edgeVisited[idx] & (1 << dir)) !== 0) continue
      const nx = x + DX[dir]
      const ny = y + DY[dir]
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
      if (skeleton[ny * width + nx] === 0) continue
      chains.push(walkEdge(idx, dir, true))
    }
  }

  const rawCount = chains.length
  if (rawCount === 0) {
    return { polylines: [], rawCount: 0, droppedCount: 0 }
  }

  // 3. Build endpoint adjacency map for open chains to prune tiny terminal spurs
  //    (e.g. Zhang-Suen corner barbs) and heal 2-way junctions seamlessly.
  const endpointMap = new Map<number, number[]>()
  const addEnd = (pix: number, id: number): void => {
    let list = endpointMap.get(pix)
    if (!list) {
      list = []
      endpointMap.set(pix, list)
    }
    list.push(id)
  }
  const removeEnd = (pix: number, id: number): void => {
    const list = endpointMap.get(pix)
    if (!list) return
    const pos = list.indexOf(id)
    if (pos !== -1) {
      list.splice(pos, 1)
      if (list.length === 0) endpointMap.delete(pix)
    }
  }

  for (const c of chains) {
    if (!c.closed) {
      addEnd(c.pixels[0], c.id)
      addEnd(c.pixels[c.pixels.length - 1], c.id)
    }
  }

  const healPixel = (pix: number): void => {
    const list = endpointMap.get(pix)
    if (!list || list.length !== 2) return
    const idA = list[0]
    const idB = list[1]
    const a = chains[idA]
    const b = chains[idB]
    if (!a.alive || !b.alive || a.closed || b.closed) return

    if (idA === idB) {
      // Single open chain whose start and end meet at a now-degree-2 pixel -> closed loop
      removeEnd(pix, idA)
      removeEnd(pix, idA)
      if (a.pixels.length > 2 && a.pixels[0] === a.pixels[a.pixels.length - 1]) {
        a.pixels.pop()
      }
      a.closed = true
      a.length = chainLengthFromPixels(a.pixels, width, true)
      return
    }

    // Merge chain b into chain a at shared pixel `pix`
    const aStart = a.pixels[0]
    const aEnd = a.pixels[a.pixels.length - 1]
    const bStart = b.pixels[0]
    const bEnd = b.pixels[b.pixels.length - 1]

    removeEnd(aStart, idA)
    removeEnd(aEnd, idA)
    removeEnd(bStart, idB)
    removeEnd(bEnd, idB)

    // Orient a so `pix` is at the end of a, and orient b so `pix` is at the start of b
    if (aStart === pix && aEnd !== pix) {
      a.pixels.reverse()
    }
    if (bEnd === pix && bStart !== pix) {
      b.pixels.reverse()
    }

    // Concatenate without duplicating shared junction pixel
    for (let i = 1; i < b.pixels.length; i++) {
      a.pixels.push(b.pixels[i])
    }
    b.alive = false

    if (a.pixels.length > 2 && a.pixels[0] === a.pixels[a.pixels.length - 1]) {
      a.pixels.pop()
      a.closed = true
      a.length = chainLengthFromPixels(a.pixels, width, true)
    } else {
      a.length = chainLengthFromPixels(a.pixels, width, false)
      addEnd(a.pixels[0], idA)
      addEnd(a.pixels[a.pixels.length - 1], idA)
    }
  }

  // Prune short terminal spurs attached to junctions (e.g. Zhang-Suen end forks)
  const spurLimit = minLength <= 0 ? 0 : Math.min(minLength, 10)
  if (spurLimit > 0) {
    let prunedAny = true
    while (prunedAny) {
      prunedAny = false
      for (const c of chains) {
        if (!c.alive || c.closed || c.length >= spurLimit) continue
        const p0 = c.pixels[0]
        const p1 = c.pixels[c.pixels.length - 1]
        if (p0 === p1) continue
        const d0 = endpointMap.get(p0)?.length ?? 0
        const d1 = endpointMap.get(p1)?.length ?? 0

        // Terminal spur: one free end (deg 1) and one junction end (deg >= 3)
        let junctionPix = -1
        if (d0 === 1 && d1 >= 3) junctionPix = p1
        else if (d1 === 1 && d0 >= 3) junctionPix = p0
        if (junctionPix === -1) continue

        // Ensure junction has at least one strictly longer surviving branch
        const incident = endpointMap.get(junctionPix)!
        let hasLonger = false
        for (const otherId of incident) {
          if (otherId !== c.id && chains[otherId].length > c.length) {
            hasLonger = true
            break
          }
        }
        if (!hasLonger) continue

        c.alive = false
        removeEnd(p0, c.id)
        removeEnd(p1, c.id)
        healPixel(junctionPix)
        prunedAny = true
      }
    }
  }

  // 4. Drop chains shorter than minLength, then heal any resulting 2-way junctions
  const minLen = Math.max(0, minLength)
  let droppedCount = 0
  const touchedPixels = new Set<number>()

  for (const c of chains) {
    if (!c.alive) {
      droppedCount++
      continue
    }
    if (c.length < minLen || c.pixels.length < 2) {
      c.alive = false
      droppedCount++
      if (!c.closed) {
        const p0 = c.pixels[0]
        const p1 = c.pixels[c.pixels.length - 1]
        removeEnd(p0, c.id)
        removeEnd(p1, c.id)
        touchedPixels.add(p0)
        touchedPixels.add(p1)
      }
    }
  }

  for (const pix of touchedPixels) {
    healPixel(pix)
  }

  // 5. Convert surviving chains to pixel-center Float32Arrays & lightly simplify
  const polylines: Polyline[] = []
  for (const c of chains) {
    if (!c.alive || c.pixels.length < 2) continue
    if (c.closed && c.pixels.length < 3) continue

    const m = c.pixels.length
    const rawPts = new Float32Array(m * 2)
    for (let i = 0; i < m; i++) {
      const idx = c.pixels[i]
      const x = idx % width
      const y = (idx - x) / width
      rawPts[2 * i] = x + 0.5
      rawPts[2 * i + 1] = y + 0.5
    }

    const pts = c.closed
      ? simplifyClosed(rawPts, simplifyEpsilon)
      : simplifyOpen(rawPts, simplifyEpsilon)
    const ptCount = pts.length >> 1
    if (ptCount < 2 || (c.closed && ptCount < 3)) continue

    const length = polylineArcLength(pts, c.closed)
    if (length < 1e-3) continue

    polylines.push({
      points: pts,
      n: ptCount,
      closed: c.closed,
      length,
    })
  }

  return { polylines, rawCount, droppedCount }
}
