import { refineCenterline, smoothChain, type InkMap } from './smooth'
import { vectorizeStrokes, type StrokeEdge } from './strokes'
import type { TourResult } from './tour'

// 8-connected neighbor offsets in clockwise order starting at N
const DX = [0, 1, 1, 1, 0, -1, -1, -1]
const DY = [-1, -1, 0, 1, 1, 1, 0, -1]
const OPP = [4, 5, 6, 7, 0, 1, 2, 3]

export interface SkeletonGraphEdge {
  id: number
  u: number
  v: number
  /** Interleaved [x0, y0, ..., xn-1, yn-1] starting at node u and ending at node v. */
  points: Float32Array
  /** Number of vertices = points.length / 2. */
  n: number
  /** Arc length in source pixels. */
  length: number
  /** Connected component index (0 .. componentCount - 1). */
  componentId: number
}

export interface SkeletonGraph {
  nodesX: Float32Array
  nodesY: Float32Array
  nodeCount: number
  edges: SkeletonGraphEdge[]
  componentCount: number
  rawEdgeCount: number
  droppedComponents: number
  droppedBorderComponents: number
}

export interface SkeletonGraphOptions {
  /** Drop isolated connected components whose total ink length is < minLength. */
  minLength: number
  /** Douglas-Peucker simplification epsilon in pixels, applied after
   *  smoothing when Bézier fitting is off (default 0.1 when smoothing, 0.4
   *  otherwise). */
  simplifyEpsilon?: number
  /** Ink coverage map; when given, edge points are refined to the sub-pixel
   *  stroke centerline before smoothing. */
  ink?: InkMap
  /** Corner-preserving Gaussian smoothing sigma in px (default 1.5; 0 = off). */
  smoothSigma?: number
  /** Turning angle (deg) treated as a corner and never smoothed (default 50). */
  cornerAngle?: number
  /** Junctions joined by an edge at most this long (px) merge into one node
   *  (default 2.5; 0 = off). */
  junctionMergeLength?: number
  /** Max deviation (px) of the piecewise cubic Bézier fit per edge
   *  (default 0.45; 0 = off, falls back to Douglas-Peucker). */
  fitTolerance?: number
  /** Edge ends at a node whose directions are within this many degrees of
   *  straight-through share one tangent (default 35; 0 = off). */
  throughAngle?: number
  /** Drop contours hugging the image border (frame rectangles / edge text). Default true. */
  dropBorderArtifacts?: boolean
}

interface RawEdge {
  id: number
  /** Pixel indices (y * width + x), starting at uPix and ending at vPix. */
  pixels: number[]
  length: number
  alive: boolean
}

function pixelsArcLength(pixels: number[], width: number): number {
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
  return len
}

function pointsArcLength(pts: Float32Array): number {
  const n = pts.length >> 1
  if (n < 2) return 0
  let len = 0
  for (let i = 1; i < n; i++) {
    len += Math.hypot(pts[2 * i] - pts[2 * (i - 1)], pts[2 * i + 1] - pts[2 * (i - 1) + 1])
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

/** Iterative Douglas-Peucker preserving exact start (0) and end (n-1) vertices. */
function simplifyOpenFixedEnds(pts: Float32Array, epsilon: number): Float32Array {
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

/** Simplify a self-loop [p0, ..., p0] while keeping vertex 0 (and closing copy) fixed. */
function simplifyLoopFixedAnchor(pts: Float32Array, epsilon: number): Float32Array {
  const n = pts.length >> 1
  if (n <= 4 || epsilon <= 0) return pts

  // Find vertex farthest from anchor 0 to split into two open halves
  const x0 = pts[0]
  const y0 = pts[1]
  let mid = 1
  let bestD2 = -1
  for (let i = 1; i < n - 1; i++) {
    const dx = pts[2 * i] - x0
    const dy = pts[2 * i + 1] - y0
    const d2 = dx * dx + dy * dy
    if (d2 > bestD2) {
      bestD2 = d2
      mid = i
    }
  }

  const s1 = simplifyOpenFixedEnds(pts.subarray(0, (mid + 1) * 2), epsilon)
  const s2 = simplifyOpenFixedEnds(pts.subarray(mid * 2, n * 2), epsilon)
  const n1 = s1.length >> 1
  const n2 = s2.length >> 1
  const total = n1 + n2 - 1
  if (total < 4) return pts

  const out = new Float32Array(total * 2)
  let o = 0
  for (let i = 0; i < n1; i++) {
    out[o++] = s1[2 * i]
    out[o++] = s1[2 * i + 1]
  }
  for (let i = 1; i < n2; i++) {
    out[o++] = s2[2 * i]
    out[o++] = s2[2 * i + 1]
  }
  return out
}

/**
 * Build a topological skeleton graph from a 1-pixel-wide binary skeleton mask:
 * - Nodes are endpoints (deg 1), junctions (deg >= 3), and pure-loop anchors
 * - Edges are 8-connected pixel chains between nodes
 * - Prunes tiny terminal barbs (Zhang-Suen spurs) without breaking connectivity
 * - Drops tiny isolated components (< minLength total ink) rather than deleting
 *   short internal edges between junctions
 * - Optionally drops border-hugging frame rectangles & cropped edge artifacts
 */
export function buildSkeletonGraph(
  skeleton: Uint8Array,
  width: number,
  height: number,
  options: SkeletonGraphOptions,
): SkeletonGraph {
  const n = width * height
  if (n === 0) {
    return {
      nodesX: new Float32Array(0),
      nodesY: new Float32Array(0),
      nodeCount: 0,
      edges: [],
      componentCount: 0,
      rawEdgeCount: 0,
      droppedComponents: 0,
      droppedBorderComponents: 0,
    }
  }

  const minLength = Math.max(0, options.minLength)
  const smoothSigma = Math.max(0, options.smoothSigma ?? 1.5)
  const cornerAngle = options.cornerAngle ?? 50
  const junctionMergeLength = Math.max(0, options.junctionMergeLength ?? 2.5)
  /** Max pixel extent (bbox side) of a contracted junction cluster. */
  const junctionMergeExtent = 2
  const ink = options.ink
  const simplifyEpsilon = options.simplifyEpsilon ?? (smoothSigma > 0 || ink ? 0.1 : 0.4)
  const dropBorderArtifacts = options.dropBorderArtifacts ?? true
  const fitTolerance = Math.max(0, options.fitTolerance ?? 0.45)
  const throughAngle = options.throughAngle ?? 35

  // 1. Build 8-connected neighbor bitmask & degree per skeleton pixel.
  //    Suppress redundant diagonal edges whenever either shared orthogonal
  //    neighbor is also foreground (eliminates 1px triangles and crossing
  //    diagonals inside junction clumps without ever breaking 8-connectivity).
  const adjMask = new Uint8Array(n)
  const deg = new Uint8Array(n)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const idx = row + x
      if (skeleton[idx] === 0) continue
      let mask = 0
      let d = 0
      for (let dir = 0; dir < 8; dir++) {
        const nx = x + DX[dir]
        const ny = y + DY[dir]
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        if (skeleton[ny * width + nx] === 0) continue
        if ((dir & 1) === 1) {
          // Skip redundant diagonal when already bridged via an orthogonal neighbor
          if (skeleton[row + nx] !== 0 || skeleton[ny * width + x] !== 0) {
            continue
          }
        }
        mask |= 1 << dir
        d++
      }
      adjMask[idx] = mask
      deg[idx] = d
    }
  }

  // 2. Walk every undirected pixel edge exactly once
  const edgeVisited = new Uint8Array(n)
  const rawEdges: RawEdge[] = []

  const walkEdge = (startIdx: number, startDir: number, pureLoop: boolean): RawEdge => {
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
      pixels.push(next)
      curr = next

      if (pureLoop && curr === startIdx) break
      if (deg[curr] !== 2) break

      const unvisited = adjMask[curr] & ~edgeVisited[curr]
      if (unvisited === 0) break
      let nextDir = -1
      for (let d = 0; d < 8; d++) {
        if ((unvisited & (1 << d)) !== 0) {
          nextDir = d
          break
        }
      }
      if (nextDir === -1) break
      dir = nextDir
    }

    return {
      id: rawEdges.length,
      pixels,
      length: pixelsArcLength(pixels, width),
      alive: true,
    }
  }

  // Pass A: walk from all endpoints (deg === 1) and junctions (deg >= 3)
  for (let idx = 0; idx < n; idx++) {
    const d = deg[idx]
    if (d !== 1 && d < 3) continue
    const mask = adjMask[idx]
    for (let dir = 0; dir < 8; dir++) {
      if ((mask & (1 << dir)) === 0) continue
      if ((edgeVisited[idx] & (1 << dir)) !== 0) continue
      rawEdges.push(walkEdge(idx, dir, false))
    }
  }

  // Pass B: walk remaining pure closed loops (every pixel has deg === 2)
  for (let idx = 0; idx < n; idx++) {
    if (deg[idx] !== 2) continue
    const mask = adjMask[idx]
    for (let dir = 0; dir < 8; dir++) {
      if ((mask & (1 << dir)) === 0) continue
      if ((edgeVisited[idx] & (1 << dir)) !== 0) continue
      rawEdges.push(walkEdge(idx, dir, true))
    }
  }

  const rawEdgeCount = rawEdges.length
  if (rawEdgeCount === 0) {
    return {
      nodesX: new Float32Array(0),
      nodesY: new Float32Array(0),
      nodeCount: 0,
      edges: [],
      componentCount: 0,
      rawEdgeCount: 0,
      droppedComponents: 0,
      droppedBorderComponents: 0,
    }
  }

  // 3. Build pixel-endpoint adjacency (self-loops register twice so list.length == degree)
  const endpointMap = new Map<number, number[]>()
  const addEnd = (pix: number, edgeId: number): void => {
    let list = endpointMap.get(pix)
    if (!list) {
      list = []
      endpointMap.set(pix, list)
    }
    list.push(edgeId)
  }
  const removeEnd = (pix: number, edgeId: number): void => {
    const list = endpointMap.get(pix)
    if (!list) return
    const pos = list.indexOf(edgeId)
    if (pos !== -1) {
      list.splice(pos, 1)
      if (list.length === 0) endpointMap.delete(pix)
    }
  }

  for (const e of rawEdges) {
    addEnd(e.pixels[0], e.id)
    addEnd(e.pixels[e.pixels.length - 1], e.id)
  }

  const healPixel = (pix: number): void => {
    const list = endpointMap.get(pix)
    if (!list || list.length !== 2) return
    const idA = list[0]
    const idB = list[1]
    if (idA === idB) return // already a single self-loop at `pix`
    const a = rawEdges[idA]
    const b = rawEdges[idB]
    if (!a.alive || !b.alive) return

    const aStart = a.pixels[0]
    const aEnd = a.pixels[a.pixels.length - 1]
    const bStart = b.pixels[0]
    const bEnd = b.pixels[b.pixels.length - 1]

    removeEnd(aStart, idA)
    removeEnd(aEnd, idA)
    removeEnd(bStart, idB)
    removeEnd(bEnd, idB)

    // Orient a so `pix` is at a's end, and b so `pix` is at b's start
    if (aStart === pix && aEnd !== pix) a.pixels.reverse()
    if (bEnd === pix && bStart !== pix) b.pixels.reverse()

    for (let i = 1; i < b.pixels.length; i++) {
      a.pixels.push(b.pixels[i])
    }
    b.alive = false
    a.length = pixelsArcLength(a.pixels, width)
    addEnd(a.pixels[0], idA)
    addEnd(a.pixels[a.pixels.length - 1], idA)
  }

  // Prune tiny terminal barbs (e.g. 1-4px Zhang-Suen corner spurs) without touching
  // internal edges connecting junctions.
  const spurLimit = minLength <= 0 ? 0 : Math.min(minLength * 0.4, 4.5)
  if (spurLimit > 0) {
    let prunedAny = true
    while (prunedAny) {
      prunedAny = false
      for (const e of rawEdges) {
        if (!e.alive || e.length >= spurLimit) continue
        const p0 = e.pixels[0]
        const p1 = e.pixels[e.pixels.length - 1]
        if (p0 === p1) continue // keep loops intact

        const d0 = endpointMap.get(p0)?.length ?? 0
        const d1 = endpointMap.get(p1)?.length ?? 0
        let jPix = -1
        if (d0 === 1 && d1 >= 3) jPix = p1
        else if (d1 === 1 && d0 >= 3) jPix = p0
        if (jPix === -1) continue

        const incident = endpointMap.get(jPix)!
        let hasLonger = false
        for (const otherId of incident) {
          if (otherId !== e.id && rawEdges[otherId].length > e.length) {
            hasLonger = true
            break
          }
        }
        if (!hasLonger) continue

        e.alive = false
        removeEnd(p0, e.id)
        removeEnd(p1, e.id)
        healPixel(jPix)
        prunedAny = true
      }
    }
  }

  // 4. Optionally prune long border-hugging edges attached to an interior component
  const minDim = Math.min(width, height)
  if (dropBorderArtifacts && minDim >= 32) {
    const tightMargin = Math.max(3, Math.round(minDim * 0.008))
    const touched = new Set<number>()
    let totalAliveLength = 0
    for (const e of rawEdges) {
      if (e.alive) totalAliveLength += e.length
    }

    for (const e of rawEdges) {
      if (!e.alive || e.length < minDim * 0.25) continue
      if (totalAliveLength - e.length < Math.max(minLength, e.length * 0.5)) continue
      let nearCount = 0
      const m = e.pixels.length
      for (let i = 0; i < m; i++) {
        const idx = e.pixels[i]
        const x = idx % width
        const y = (idx - x) / width
        if (
          x < tightMargin ||
          x >= width - tightMargin ||
          y < tightMargin ||
          y >= height - tightMargin
        ) {
          nearCount++
        }
      }
      if (nearCount / m >= 0.9) {
        const p0 = e.pixels[0]
        const p1 = e.pixels[m - 1]
        e.alive = false
        totalAliveLength -= e.length
        removeEnd(p0, e.id)
        removeEnd(p1, e.id)
        touched.add(p0)
        touched.add(p1)
      }
    }
    for (const pix of touched) healPixel(pix)
  }

  // 5. Find connected components over alive edges
  interface RawComponent {
    edgeIds: number[]
    inkLength: number
    isBorderArtifact: boolean
  }

  const edgeVisitedComp = new Uint8Array(rawEdges.length)
  const rawComponents: RawComponent[] = []
  let droppedComponents = 0

  const borderMargin = Math.max(4, Math.round(minDim * 0.014))
  const edgeBand = Math.max(4, Math.round(minDim * 0.02))
  const maxEdgeDepth = Math.max(6, Math.round(minDim * 0.035))

  for (const seed of rawEdges) {
    if (!seed.alive || edgeVisitedComp[seed.id] !== 0) continue

    const compEdges: number[] = []
    const queue: number[] = [seed.id]
    edgeVisitedComp[seed.id] = 1

    let head = 0
    while (head < queue.length) {
      const eid = queue[head++]
      compEdges.push(eid)
      const e = rawEdges[eid]
      const ends = [e.pixels[0], e.pixels[e.pixels.length - 1]]
      for (const pix of ends) {
        const incident = endpointMap.get(pix)
        if (!incident) continue
        for (const otherId of incident) {
          if (rawEdges[otherId].alive && edgeVisitedComp[otherId] === 0) {
            edgeVisitedComp[otherId] = 1
            queue.push(otherId)
          }
        }
      }
    }

    let inkLength = 0
    let totalPix = 0
    let nearAnyBorder = 0
    let nearTop = 0
    let nearBot = 0
    let nearLeft = 0
    let nearRight = 0
    let minX = width
    let maxX = -1
    let minY = height
    let maxY = -1

    for (const eid of compEdges) {
      const e = rawEdges[eid]
      inkLength += e.length
      const pix = e.pixels
      for (let i = 0; i < pix.length; i++) {
        const idx = pix[i]
        const x = idx % width
        const y = (idx - x) / width
        totalPix++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
        if (
          x < borderMargin ||
          x >= width - borderMargin ||
          y < borderMargin ||
          y >= height - borderMargin
        ) {
          nearAnyBorder++
        }
        if (y < edgeBand) nearTop++
        if (y >= height - edgeBand) nearBot++
        if (x < edgeBand) nearLeft++
        if (x >= width - edgeBand) nearRight++
      }
    }

    if (inkLength < minLength || totalPix < 2) {
      for (const eid of compEdges) rawEdges[eid].alive = false
      droppedComponents++
      continue
    }

    let isBorderArtifact = false
    if (dropBorderArtifacts && minDim >= 32) {
      if (nearAnyBorder / totalPix >= 0.75) {
        isBorderArtifact = true
      } else if (nearTop / totalPix >= 0.8 && maxY < maxEdgeDepth) {
        isBorderArtifact = true
      } else if (nearBot / totalPix >= 0.8 && height - 1 - minY < maxEdgeDepth) {
        isBorderArtifact = true
      } else if (nearLeft / totalPix >= 0.8 && maxX < maxEdgeDepth) {
        isBorderArtifact = true
      } else if (nearRight / totalPix >= 0.8 && width - 1 - minX < maxEdgeDepth) {
        isBorderArtifact = true
      }
    }

    rawComponents.push({ edgeIds: compEdges, inkLength, isBorderArtifact })
  }

  // Only drop border artifacts if at least one non-border component survives
  const hasInterior = rawComponents.some((c) => !c.isBorderArtifact)
  const keptComponents: RawComponent[] = []
  let droppedBorderComponents = 0
  for (const c of rawComponents) {
    if (hasInterior && c.isBorderArtifact) {
      for (const eid of c.edgeIds) rawEdges[eid].alive = false
      droppedBorderComponents++
    } else {
      keptComponents.push(c)
    }
  }

  if (keptComponents.length === 0) {
    return {
      nodesX: new Float32Array(0),
      nodesY: new Float32Array(0),
      nodeCount: 0,
      edges: [],
      componentCount: 0,
      rawEdgeCount,
      droppedComponents,
      droppedBorderComponents,
    }
  }

  // Sort components by descending ink length so component 0 is the main figure
  keptComponents.sort((a, b) => b.inkLength - a.inkLength)

  // 6. Contract junction clusters: junction pairs joined by a tiny edge (thinning
  //    debris where strokes merge) collapse into one node at their centroid, so
  //    the walk doesn't zig-zag through 1-2px ladders and micro-loops.
  const degOf = (pix: number): number => endpointMap.get(pix)?.length ?? 0
  const clusterParent = new Map<number, number>()
  const findCluster = (pix: number): number => {
    let r = pix
    let p = clusterParent.get(r)
    while (p !== undefined && p !== r) {
      r = p
      p = clusterParent.get(r)
    }
    let cur = pix
    while (cur !== r) {
      const nxt = clusterParent.get(cur)!
      clusterParent.set(cur, r)
      cur = nxt
    }
    return r
  }
  const isTinyJunctionEdge = (re: RawEdge): boolean => {
    if (junctionMergeLength <= 0 || re.length > junctionMergeLength) return false
    const p0 = re.pixels[0]
    const p1 = re.pixels[re.pixels.length - 1]
    return p0 !== p1 && degOf(p0) >= 3 && degOf(p1) >= 3
  }
  // Cluster pixel bounds (keyed by root) cap contraction to a small extent, so
  // chains of tiny edges never snowball into one star-shaped hub.
  const clusterBounds = new Map<number, [number, number, number, number]>()
  const boundsOf = (root: number): [number, number, number, number] => {
    const b = clusterBounds.get(root)
    if (b) return b
    const x = root % width
    const y = (root - x) / width
    return [x, y, x, y]
  }
  const tinyEdges: RawEdge[] = []
  for (const comp of keptComponents) {
    // Never contract a component made only of tiny edges (it would vanish).
    let hasLong = false
    for (const eid of comp.edgeIds) {
      const re = rawEdges[eid]
      if (re.alive && !isTinyJunctionEdge(re)) {
        hasLong = true
        break
      }
    }
    if (!hasLong) continue
    for (const eid of comp.edgeIds) {
      const re = rawEdges[eid]
      if (re.alive && isTinyJunctionEdge(re)) tinyEdges.push(re)
    }
  }
  tinyEdges.sort((a, b) => a.length - b.length || a.id - b.id)
  for (const re of tinyEdges) {
    const a = findCluster(re.pixels[0])
    const b = findCluster(re.pixels[re.pixels.length - 1])
    if (a === b) continue
    const ba = boundsOf(a)
    const bb = boundsOf(b)
    const merged: [number, number, number, number] = [
      Math.min(ba[0], bb[0]),
      Math.min(ba[1], bb[1]),
      Math.max(ba[2], bb[2]),
      Math.max(ba[3], bb[3]),
    ]
    if (Math.max(merged[2] - merged[0], merged[3] - merged[1]) > junctionMergeExtent) continue
    if (!clusterParent.has(a)) clusterParent.set(a, a)
    clusterParent.set(b, a)
    clusterBounds.set(a, merged)
    clusterBounds.delete(b)
  }

  interface Cluster {
    x: number
    y: number
    /** Max member distance from centroid + slack: chain points inside are trimmed. */
    radius: number
    size: number
  }
  const clusters = new Map<number, Cluster>()
  if (clusterParent.size > 0) {
    const members = new Map<number, number[]>()
    for (const pix of clusterParent.keys()) {
      const r = findCluster(pix)
      let list = members.get(r)
      if (!list) {
        list = []
        members.set(r, list)
      }
      list.push(pix)
    }
    for (const [r, list] of members) {
      let sx = 0
      let sy = 0
      for (const pix of list) {
        const x = pix % width
        sx += x + 0.5
        sy += (pix - x) / width + 0.5
      }
      const cx = sx / list.length
      const cy = sy / list.length
      let rad = 0
      for (const pix of list) {
        const x = pix % width
        const d = Math.hypot(x + 0.5 - cx, (pix - x) / width + 0.5 - cy)
        if (d > rad) rad = d
      }
      clusters.set(r, { x: cx, y: cy, radius: rad + 0.75, size: list.length })
    }
  }
  const clusterOf = (pix: number): Cluster | undefined =>
    clusterParent.has(pix) ? clusters.get(findCluster(pix)) : undefined

  // 7. Materialize graph nodes and polished edges: sub-pixel refinement,
  //    corner-preserving smoothing, then piecewise cubic Bézier fitting.
  const pixToNode = new Map<number, number>()
  const nodeXList: number[] = []
  const nodeYList: number[] = []

  const getOrCreateNode = (pix0: number): number => {
    const pix = clusterParent.has(pix0) ? findCluster(pix0) : pix0
    const existing = pixToNode.get(pix)
    if (existing !== undefined) return existing
    const id = nodeXList.length
    const c = clusters.get(pix)
    if (c) {
      nodeXList.push(c.x)
      nodeYList.push(c.y)
    } else {
      const x = pix % width
      const y = (pix - x) / width
      nodeXList.push(x + 0.5)
      nodeYList.push(y + 0.5)
    }
    pixToNode.set(pix, id)
    return id
  }

  const polishedEdges: StrokeEdge[] = []
  for (let compId = 0; compId < keptComponents.length; compId++) {
    const comp = keptComponents[compId]
    for (const eid of comp.edgeIds) {
      const re = rawEdges[eid]
      if (!re.alive || re.pixels.length < 2) continue

      const p0 = re.pixels[0]
      const p1 = re.pixels[re.pixels.length - 1]
      const c0 = clusterOf(p0)
      const c1 = clusterOf(p1)
      // Tiny edges inside a contracted cluster disappear into its node.
      if (c0 && c0 === c1 && re.length <= junctionMergeLength) continue

      const u = getOrCreateNode(p0)
      const v = getOrCreateNode(p1)
      let lo = 0
      let hi = re.pixels.length - 1
      // Trim chain pixels that lie inside a contracted cluster so the edge
      // leaves the cluster centroid cleanly (no back-tracking hook).
      const inside = (pix: number, c: Cluster): boolean => {
        const x = pix % width
        return Math.hypot(x + 0.5 - c.x, (pix - x) / width + 0.5 - c.y) < c.radius
      }
      if (c0 && c0.size > 1) {
        while (hi - lo > 1 && inside(re.pixels[lo + 1], c0)) lo++
      }
      if (c1 && c1.size > 1) {
        while (hi - lo > 1 && inside(re.pixels[hi - 1], c1)) hi--
      }
      const m = hi - lo + 1
      const rawPts = new Float32Array(m * 2)
      for (let i = 0; i < m; i++) {
        const idx = re.pixels[lo + i]
        const x = idx % width
        const y = (idx - x) / width
        rawPts[2 * i] = x + 0.5
        rawPts[2 * i + 1] = y + 0.5
      }
      rawPts[0] = nodeXList[u]
      rawPts[1] = nodeYList[u]
      rawPts[2 * (m - 1)] = nodeXList[v]
      rawPts[2 * (m - 1) + 1] = nodeYList[v]

      // Pure loops (anchor touches only this edge) may move their anchor;
      // all other edges keep both node endpoints exact so they still meet.
      const pureLoop = u === v && !c0 && degOf(p0) === 2
      polishedEdges.push({ u, v, pts: rawPts, compId, pureLoop })
    }
  }

  const edges: SkeletonGraphEdge[] = []
  const addEdge = (u: number, v: number, pts: Float32Array, componentId: number): void => {
    const length = pointsArcLength(pts)
    // A zero-length edge between two nodes still carries connectivity.
    if (pts.length < 4 || (length < 1e-6 && u === v)) return
    edges.push({ id: edges.length, u, v, points: pts, n: pts.length >> 1, length, componentId })
  }
  let nodesX = nodeXList
  let nodesY = nodeYList
  if (fitTolerance > 0) {
    const fitted = vectorizeStrokes(nodeXList, nodeYList, polishedEdges, {
      ink,
      sigma: smoothSigma,
      cornerAngle,
      throughAngle,
      tolerance: fitTolerance,
    })
    nodesX = fitted.nodesX
    nodesY = fitted.nodesY
    for (const e of fitted.edges) addEdge(e.u, e.v, e.pts, e.compId)
  } else {
    for (const { u, v, pts, compId, pureLoop } of polishedEdges) {
      let p = ink ? refineCenterline(pts, ink, { closed: pureLoop }) : pts
      if (smoothSigma > 0) p = smoothChain(p, { sigma: smoothSigma, cornerAngle, closed: pureLoop })
      if (pureLoop) {
        nodesX[u] = p[0]
        nodesY[u] = p[1]
      }
      addEdge(u, v, u === v ? simplifyLoopFixedAnchor(p, simplifyEpsilon) : simplifyOpenFixedEnds(p, simplifyEpsilon), compId)
    }
  }

  return {
    nodesX: new Float32Array(nodesX),
    nodesY: new Float32Array(nodesY),
    nodeCount: nodesX.length,
    edges,
    componentCount: keptComponents.length,
    rawEdgeCount,
    droppedComponents,
    droppedBorderComponents,
  }
}

// ---------- Component MST Bridging (Exact Borůvka + Cell-Level Spatial Grid) ----------

interface ComponentBridge {
  edgeA: number
  vertA: number
  edgeB: number
  vertB: number
  dist: number
  /** Curved bridge from A to B; straight when absent. */
  curve?: Float32Array
}

/** Longest gap (px) bridged as the continuation of a broken line. */
const MAX_ALIGNED_GAP = 16

/**
 * Bridges between free stroke ends that continue each other across a gap
 * (dashes, broken arcs), best aligned and shortest first. These read as part of
 * the line, where the nearest-point bridge would hop sideways to a neighbour.
 */
function findAlignedBridges(graph: SkeletonGraph): ComponentBridge[] {
  const degree = new Uint32Array(graph.nodeCount)
  for (const e of graph.edges) {
    degree[e.u]++
    degree[e.v]++
  }
  interface FreeEnd {
    edge: number
    vert: number
    comp: number
    x: number
    y: number
    dx: number
    dy: number
  }
  const ends: FreeEnd[] = []
  graph.edges.forEach((e, edge) => {
    for (const atStart of [true, false]) {
      if (e.u === e.v || degree[atStart ? e.u : e.v] !== 1) continue
      const vert = atStart ? 0 : e.n - 1
      const step = atStart ? 1 : -1
      const x = e.points[2 * vert]
      const y = e.points[2 * vert + 1]
      let k = vert
      let l = 0
      while (l < 8 && k + step >= 0 && k + step < e.n) {
        k += step
        l = Math.hypot(e.points[2 * k] - x, e.points[2 * k + 1] - y)
      }
      if (l < 3) continue
      ends.push({ edge, vert, comp: e.componentId, x, y, dx: (x - e.points[2 * k]) / l, dy: (y - e.points[2 * k + 1]) / l })
    }
  })
  ends.sort((a, b) => a.x - b.x)
  const found: { a: FreeEnd; b: FreeEnd; gap: number; cost: number }[] = []
  for (let i = 0; i < ends.length; i++) {
    const a = ends[i]
    for (let j = i + 1; j < ends.length && ends[j].x - a.x <= MAX_ALIGNED_GAP; j++) {
      const b = ends[j]
      if (a.comp === b.comp) continue
      const gx = b.x - a.x
      const gy = b.y - a.y
      const gap = Math.hypot(gx, gy)
      if (gap > MAX_ALIGNED_GAP || gap < 1e-6) continue
      const align = Math.min(a.dx * gx + a.dy * gy, -(b.dx * gx + b.dy * gy)) / gap
      if (align > 0.92) found.push({ a, b, gap, cost: gap * (1 + 10 * (1 - align)) })
    }
  }
  found.sort((p, q) => p.cost - q.cost)
  const parent = Int32Array.from({ length: graph.componentCount }, (_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const used = new Set<FreeEnd>()
  const bridges: ComponentBridge[] = []
  for (const { a, b, gap } of found) {
    const ra = find(a.comp)
    const rb = find(b.comp)
    if (ra === rb || used.has(a) || used.has(b)) continue
    parent[ra] = rb
    used.add(a)
    used.add(b)
    const n = Math.max(2, Math.ceil(gap / 1.5))
    const curve = new Float32Array(2 * n + 2)
    const h = gap / 3
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const m = 1 - t
      const c0 = m * m * m
      const c1 = 3 * m * m * t
      const c2 = 3 * m * t * t
      const c3 = t * t * t
      curve[2 * i] = c0 * a.x + c1 * (a.x + a.dx * h) + c2 * (b.x + b.dx * h) + c3 * b.x
      curve[2 * i + 1] = c0 * a.y + c1 * (a.y + a.dy * h) + c2 * (b.y + b.dy * h) + c3 * b.y
    }
    bridges.push({ edgeA: a.edge, vertA: a.vert, edgeB: b.edge, vertB: b.vert, dist: pointsArcLength(curve), curve })
  }
  return bridges
}

function findComponentMstBridges(graph: SkeletonGraph): ComponentBridge[] {
  const k = graph.componentCount
  if (k <= 1 || graph.edges.length === 0) return []

  // Collect all candidate vertices across all edges
  let totalVerts = 0
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i]
    // For self-loops, skip the closing duplicate vertex at e.n - 1
    totalVerts += e.u === e.v ? Math.max(1, e.n - 1) : e.n
  }

  const vx = new Float32Array(totalVerts)
  const vy = new Float32Array(totalVerts)
  const vEdge = new Int32Array(totalVerts)
  const vIdx = new Int32Array(totalVerts)
  const vComp = new Int32Array(totalVerts)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let pos = 0

  for (let ei = 0; ei < graph.edges.length; ei++) {
    const e = graph.edges[ei]
    const limit = e.u === e.v ? Math.max(1, e.n - 1) : e.n
    const pts = e.points
    for (let vi = 0; vi < limit; vi++) {
      const x = pts[2 * vi]
      const y = pts[2 * vi + 1]
      vx[pos] = x
      vy[pos] = y
      vEdge[pos] = ei
      vIdx[pos] = vi
      vComp[pos] = e.componentId
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      pos++
    }
  }

  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const maxGridDim = 128
  const targetCell = Math.max(
    4,
    Math.sqrt((spanX * spanY) / Math.max(1, totalVerts * 0.5)),
    spanX / (maxGridDim - 1),
    spanY / (maxGridDim - 1),
  )
  const gridW = Math.max(1, Math.min(maxGridDim, Math.floor(spanX / targetCell) + 1))
  const gridH = Math.max(1, Math.min(maxGridDim, Math.floor(spanY / targetCell) + 1))
  const cellSize = Math.max(
    targetCell,
    spanX / Math.max(1, gridW - 1e-3),
    spanY / Math.max(1, gridH - 1e-3),
  )
  const cellSizeSq = cellSize * cellSize
  const numCells = gridW * gridH

  const cellHead = new Int32Array(numCells).fill(-1)
  const vertNext = new Int32Array(totalVerts)
  const occupiedCells: number[] = []

  for (let i = 0; i < totalVerts; i++) {
    const gx = Math.min(gridW - 1, Math.max(0, Math.floor((vx[i] - minX) / cellSize)))
    const gy = Math.min(gridH - 1, Math.max(0, Math.floor((vy[i] - minY) / cellSize)))
    const cell = gy * gridW + gx
    if (cellHead[cell] === -1) occupiedCells.push(cell)
    vertNext[i] = cellHead[cell]
    cellHead[cell] = i
  }

  // Union-Find over original components 0 .. k-1
  const ufParent = new Int32Array(k)
  const ufRank = new Uint8Array(k)
  for (let i = 0; i < k; i++) ufParent[i] = i

  const find = (a: number): number => {
    let r = a
    while (ufParent[r] !== r) r = ufParent[r]
    let cur = a
    while (cur !== r) {
      const nxt = ufParent[cur]
      ufParent[cur] = r
      cur = nxt
    }
    return r
  }

  const union = (a: number, b: number): boolean => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return false
    if (ufRank[ra] < ufRank[rb]) ufParent[ra] = rb
    else if (ufRank[ra] > ufRank[rb]) ufParent[rb] = ra
    else {
      ufParent[rb] = ra
      ufRank[ra]++
    }
    return true
  }

  const cellOwner = new Int32Array(numCells)
  const bestD2 = new Float64Array(k)
  const bestU = new Int32Array(k)
  const bestV = new Int32Array(k)
  const bridges = findAlignedBridges(graph)
  let remaining = k
  for (const b of bridges) {
    union(graph.edges[b.edgeA].componentId, graph.edges[b.edgeB].componentId)
    remaining--
  }

  // Reusable scratch buffers for cell vertex comparisons
  const cellRoots: number[] = []

  while (remaining > 1) {
    cellOwner.fill(-1)
    for (let oi = 0; oi < occupiedCells.length; oi++) {
      const cell = occupiedCells[oi]
      let v = cellHead[cell]
      let owner = find(vComp[v])
      v = vertNext[v]
      while (v !== -1) {
        const r = find(vComp[v])
        if (r !== owner) {
          owner = -2
          break
        }
        v = vertNext[v]
      }
      cellOwner[cell] = owner
    }

    bestD2.fill(Infinity)
    bestU.fill(-1)
    bestV.fill(-1)

    // Pass 1: check mixed cells first to establish ultra-tight upper bounds
    for (let oi = 0; oi < occupiedCells.length; oi++) {
      const cell = occupiedCells[oi]
      if (cellOwner[cell] !== -2) continue
      for (let u = cellHead[cell]; u !== -1; u = vertNext[u]) {
        const ru = find(vComp[u])
        const ux = vx[u]
        const uy = vy[u]
        for (let v = vertNext[u]; v !== -1; v = vertNext[v]) {
          const rv = find(vComp[v])
          if (ru === rv) continue
          const dx = vx[v] - ux
          const dy = vy[v] - uy
          const d2 = dx * dx + dy * dy
          if (d2 < bestD2[ru]) {
            bestD2[ru] = d2
            bestU[ru] = u
            bestV[ru] = v
          }
          if (d2 < bestD2[rv]) {
            bestD2[rv] = d2
            bestU[rv] = v
            bestV[rv] = u
          }
        }
      }
    }

    const compareCells = (cell0: number, cell1: number, r: number): void => {
      for (let u = cellHead[cell0]; u !== -1; u = vertNext[u]) {
        if (find(vComp[u]) !== r) continue
        const ux = vx[u]
        const uy = vy[u]
        for (let v = cellHead[cell1]; v !== -1; v = vertNext[v]) {
          if (find(vComp[v]) === r) continue
          const dx = vx[v] - ux
          const dy = vy[v] - uy
          const d2 = dx * dx + dy * dy
          if (d2 < bestD2[r]) {
            bestD2[r] = d2
            bestU[r] = u
            bestV[r] = v
          }
        }
      }
    }

    // Pass 2: expand Chebyshev rings from each occupied cell, pruning by bestD2[r]
    for (let oi = 0; oi < occupiedCells.length; oi++) {
      const cell0 = occupiedCells[oi]
      const owner0 = cellOwner[cell0]
      cellRoots.length = 0
      if (owner0 >= 0) {
        cellRoots.push(owner0)
      } else {
        for (let u = cellHead[cell0]; u !== -1; u = vertNext[u]) {
          const r = find(vComp[u])
          if (!cellRoots.includes(r)) cellRoots.push(r)
        }
      }

      const gx0 = cell0 % gridW
      const gy0 = (cell0 - gx0) / gridW
      const maxRing = Math.max(gx0, gridW - 1 - gx0, gy0, gridH - 1 - gy0)

      for (let ri = 0; ri < cellRoots.length; ri++) {
        const r = cellRoots[ri]

        const checkCandidateCell = (gx1: number, gy1: number): void => {
          const cell1 = gy1 * gridW + gx1
          const owner1 = cellOwner[cell1]
          if (owner1 === -1 || owner1 === r) return
          const dgx = Math.max(0, Math.abs(gx1 - gx0) - 1)
          const dgy = Math.max(0, Math.abs(gy1 - gy0) - 1)
          if ((dgx * dgx + dgy * dgy) * cellSizeSq >= bestD2[r]) return
          compareCells(cell0, cell1, r)
        }

        for (let ring = 1; ring <= maxRing; ring++) {
          if (ring > 1) {
            const minRingDist = (ring - 1) * cellSize
            if (minRingDist * minRingDist >= bestD2[r]) break
          }

          const xMin = Math.max(0, gx0 - ring)
          const xMax = Math.min(gridW - 1, gx0 + ring)
          if (gy0 - ring >= 0) {
            for (let gx = xMin; gx <= xMax; gx++) checkCandidateCell(gx, gy0 - ring)
          }
          if (gy0 + ring < gridH) {
            for (let gx = xMin; gx <= xMax; gx++) checkCandidateCell(gx, gy0 + ring)
          }
          const yInMin = Math.max(0, gy0 - ring + 1)
          const yInMax = Math.min(gridH - 1, gy0 + ring - 1)
          if (gx0 - ring >= 0) {
            for (let gy = yInMin; gy <= yInMax; gy++) checkCandidateCell(gx0 - ring, gy)
          }
          if (gx0 + ring < gridW) {
            for (let gy = yInMin; gy <= yInMax; gy++) checkCandidateCell(gx0 + ring, gy)
          }
        }
      }
    }

    // Commit cheapest bridges for this Borůvka round
    let mergedAny = false
    for (let c = 0; c < k; c++) {
      if (find(c) !== c) continue
      const u = bestU[c]
      const v = bestV[c]
      if (u === -1 || v === -1) continue
      if (union(vComp[u], vComp[v])) {
        bridges.push({
          edgeA: vEdge[u],
          vertA: vIdx[u],
          edgeB: vEdge[v],
          vertB: vIdx[v],
          dist: Math.sqrt(bestD2[c]),
        })
        remaining--
        mergedAny = true
      }
    }
    if (!mergedAny) break
  }

  return bridges
}

// ---------- Unified Eulerian Graph Construction & Hierholzer Closed Walk ----------

interface WalkEdge {
  u: number
  v: number
  points: Float32Array
  n: number
  length: number
  isBridge: boolean
  mult: number
  /** Unit tangent leaving u -> next vertex, and leaving v -> prev vertex. */
  dirUX: number
  dirUY: number
  dirVX: number
  dirVY: number
}

function makeWalkEdge(
  u: number,
  v: number,
  points: Float32Array,
  length: number,
  isBridge: boolean,
  mult: number,
): WalkEdge {
  const n = points.length >> 1
  let ux = points[2] - points[0]
  let uy = points[3] - points[1]
  const uLen = Math.hypot(ux, uy)
  if (uLen > 1e-9) {
    ux /= uLen
    uy /= uLen
  } else {
    ux = 1
    uy = 0
  }

  let vx = points[2 * (n - 2)] - points[2 * (n - 1)]
  let vy = points[2 * (n - 2) + 1] - points[2 * (n - 1) + 1]
  const vLen = Math.hypot(vx, vy)
  if (vLen > 1e-9) {
    vx /= vLen
    vy /= vLen
  } else {
    vx = -ux
    vy = -uy
  }

  return {
    u,
    v,
    points,
    n,
    length,
    isBridge,
    mult,
    dirUX: ux,
    dirUY: uy,
    dirVX: vx,
    dirVY: vy,
  }
}

/**
 * Produce ONE closed walk over a skeleton graph:
 * 1. Connects multiple components (bridges traversed out & back): first across
 *    gaps where one stroke continues another, then by exact Euclidean MST.
 * 2. Augments each component to an Eulerian multigraph (all even degrees) by
 *    duplicating shortest ink edges along odd-vertex pairings (greedy adjacent
 *    pairing + MST bottom-up parity pass), ensuring every edge is covered with
 *    zero empty-space jumps inside components.
 * 3. Runs iterative Hierholzer's algorithm with direction-continuity preference.
 *
 * Retracing along existing ink counts toward `contourLength`, while only
 * inter-component bridges count toward `connectorLength` and `connectorLengthRatio`.
 */
export function buildGraphTour(graph: SkeletonGraph): TourResult {
  if (graph.edges.length === 0 || graph.nodeCount === 0) {
    return {
      points: new Float32Array(0),
      n: 0,
      contourLength: 0,
      connectorLength: 0,
      connectorLengthRatio: 0,
    }
  }

  // 1. Find exact component-MST bridges before splitting edges
  const bridges = findComponentMstBridges(graph)

  // 2. Split edges at any interior bridge attachment vertex
  const nodesX: number[] = Array.from(graph.nodesX)
  const nodesY: number[] = Array.from(graph.nodesY)
  const splitMap = new Map<number, Map<number, number>>() // edgeId -> (vertIdx -> nodeId)

  const registerBridgeAttachment = (edgeId: number, vertIdx: number): number => {
    const e = graph.edges[edgeId]
    if (vertIdx <= 0) return e.u
    if (vertIdx >= e.n - 1) return e.v

    let edgeSplits = splitMap.get(edgeId)
    if (!edgeSplits) {
      edgeSplits = new Map<number, number>()
      splitMap.set(edgeId, edgeSplits)
    }
    const existing = edgeSplits.get(vertIdx)
    if (existing !== undefined) return existing

    const newNode = nodesX.length
    nodesX.push(e.points[2 * vertIdx])
    nodesY.push(e.points[2 * vertIdx + 1])
    edgeSplits.set(vertIdx, newNode)
    return newNode
  }

  const resolvedBridges: Array<{ nodeA: number; nodeB: number; dist: number; curve?: Float32Array }> = []
  for (const b of bridges) {
    const nodeA = registerBridgeAttachment(b.edgeA, b.vertA)
    const nodeB = registerBridgeAttachment(b.edgeB, b.vertB)
    resolvedBridges.push({ nodeA, nodeB, dist: b.dist, curve: b.curve })
  }

  const walkEdges: WalkEdge[] = []
  for (let ei = 0; ei < graph.edges.length; ei++) {
    const e = graph.edges[ei]
    const edgeSplits = splitMap.get(ei)
    if (!edgeSplits || edgeSplits.size === 0) {
      walkEdges.push(makeWalkEdge(e.u, e.v, e.points, e.length, false, 1))
      continue
    }

    const sortedIdx = Array.from(edgeSplits.keys()).sort((a, b) => a - b)
    let prevVert = 0
    let prevNode = e.u
    for (let si = 0; si <= sortedIdx.length; si++) {
      const nextVert = si < sortedIdx.length ? sortedIdx[si] : e.n - 1
      const nextNode = si < sortedIdx.length ? edgeSplits.get(nextVert)! : e.v
      if (nextVert > prevVert) {
        const subPts = e.points.slice(prevVert * 2, (nextVert + 1) * 2)
        const subLen = pointsArcLength(subPts)
        walkEdges.push(makeWalkEdge(prevNode, nextNode, subPts, subLen, false, 1))
      }
      prevVert = nextVert
      prevNode = nextNode
    }
  }

  const totalNodes = nodesX.length
  const inkEdgeCount = walkEdges.length

  // 3. Per-component Eulerian parity augmentation on ink edges only
  const parity = new Uint8Array(totalNodes)
  for (let i = 0; i < inkEdgeCount; i++) {
    const e = walkEdges[i]
    if (e.u !== e.v) {
      parity[e.u] ^= 1
      parity[e.v] ^= 1
    }
  }

  // Sort non-self-loop ink edges by length ascending for both greedy odd-pair
  // matching and Kruskal minimum spanning forest.
  const sortedInkIds: number[] = []
  for (let i = 0; i < inkEdgeCount; i++) {
    if (walkEdges[i].u !== walkEdges[i].v) sortedInkIds.push(i)
  }
  sortedInkIds.sort((a, b) => walkEdges[a].length - walkEdges[b].length)

  // Step 3a: Greedily duplicate shortest direct edges between adjacent odd-degree nodes
  for (let i = 0; i < sortedInkIds.length; i++) {
    const eid = sortedInkIds[i]
    const e = walkEdges[eid]
    if (parity[e.u] === 1 && parity[e.v] === 1) {
      e.mult = 2
      parity[e.u] = 0
      parity[e.v] = 0
    }
  }

  // Step 3b: Resolve any remaining odd-degree nodes via MST bottom-up parity pass
  let hasOdd = false
  for (let i = 0; i < totalNodes; i++) {
    if (parity[i] === 1) {
      hasOdd = true
      break
    }
  }

  if (hasOdd) {
    const ufP = new Int32Array(totalNodes)
    const ufR = new Uint8Array(totalNodes)
    for (let i = 0; i < totalNodes; i++) ufP[i] = i
    const findNode = (x: number): number => {
      let r = x
      while (ufP[r] !== r) r = ufP[r]
      let cur = x
      while (cur !== r) {
        const nxt = ufP[cur]
        ufP[cur] = r
        cur = nxt
      }
      return r
    }

    const treeAdj: Array<Array<{ to: number; edgeId: number }>> = Array.from(
      { length: totalNodes },
      () => [],
    )
    for (let i = 0; i < sortedInkIds.length; i++) {
      const eid = sortedInkIds[i]
      const e = walkEdges[eid]
      const ra = findNode(e.u)
      const rb = findNode(e.v)
      if (ra !== rb) {
        if (ufR[ra] < ufR[rb]) ufP[ra] = rb
        else if (ufR[ra] > ufR[rb]) ufP[rb] = ra
        else {
          ufP[rb] = ra
          ufR[ra]++
        }
        treeAdj[e.u].push({ to: e.v, edgeId: eid })
        treeAdj[e.v].push({ to: e.u, edgeId: eid })
      }
    }

    const visitedTree = new Uint8Array(totalNodes)
    const parentEdge = new Int32Array(totalNodes).fill(-1)
    const parentNode = new Int32Array(totalNodes).fill(-1)
    const order = new Int32Array(totalNodes)

    for (let root = 0; root < totalNodes; root++) {
      if (visitedTree[root] !== 0 || treeAdj[root].length === 0) continue

      let head = 0
      let tail = 0
      visitedTree[root] = 1
      order[tail++] = root

      while (head < tail) {
        const u = order[head++]
        const neighbors = treeAdj[u]
        for (let ni = 0; ni < neighbors.length; ni++) {
          const { to, edgeId } = neighbors[ni]
          if (visitedTree[to] === 0) {
            visitedTree[to] = 1
            parentNode[to] = u
            parentEdge[to] = edgeId
            order[tail++] = to
          }
        }
      }

      // Post-order bottom-up parity elimination (symmetric difference keeps mult in {1, 2})
      for (let i = tail - 1; i >= 1; i--) {
        const v = order[i]
        if (parity[v] === 1) {
          const pe = parentEdge[v]
          const p = parentNode[v]
          walkEdges[pe].mult = walkEdges[pe].mult === 1 ? 2 : 1
          parity[v] = 0
          parity[p] ^= 1
        }
      }
    }
  }

  // 4. Add doubled MST bridges (out and back -> +2 degree at each endpoint, preserves even parity)
  for (const b of resolvedBridges) {
    const pts = b.curve ?? new Float32Array([
      nodesX[b.nodeA],
      nodesY[b.nodeA],
      nodesX[b.nodeB],
      nodesY[b.nodeB],
    ])
    walkEdges.push(makeWalkEdge(b.nodeA, b.nodeB, pts, b.dist, true, 2))
  }

  // 5. Iterative Hierholzer's Eulerian circuit with direction continuity
  const totalEdges = walkEdges.length
  const adj: number[][] = Array.from({ length: totalNodes }, () => [])
  const rem = new Uint8Array(totalEdges)
  let totalTraversals = 0

  for (let ei = 0; ei < totalEdges; ei++) {
    const e = walkEdges[ei]
    rem[ei] = e.mult
    totalTraversals += e.mult
    adj[e.u].push(ei)
    if (e.u !== e.v) adj[e.v].push(ei)
  }

  // Start at a node belonging to the primary (longest) component
  const startNode = walkEdges[0].u
  const adjCursor = new Int32Array(totalNodes)

  const stackNode: number[] = [startNode]
  const stackEdge: number[] = [-1]
  const stackFwd: boolean[] = [true]

  const revEdge: number[] = []
  const revFwd: boolean[] = []

  const pickNextEdge = (
    u: number,
    inEdge: number,
    inFwd: boolean,
  ): { edgeId: number; fwd: boolean } | null => {
    const list = adj[u]
    const degU = list.length

    if (degU > 16) {
      let cur = adjCursor[u]
      while (cur < degU && rem[list[cur]] === 0) cur++
      adjCursor[u] = cur
      if (cur >= degU) return null
      const eid = list[cur]
      const e = walkEdges[eid]
      return { edgeId: eid, fwd: e.u === u }
    }

    // Compute incoming travel unit direction for smooth straight-through preference
    let inDX = 0
    let inDY = 0
    const hasIn = inEdge !== -1
    if (hasIn) {
      const ie = walkEdges[inEdge]
      // If we traversed inEdge forward (u -> v), we arrived at v traveling opposite to dirV
      if (inFwd) {
        inDX = -ie.dirVX
        inDY = -ie.dirVY
      } else {
        inDX = -ie.dirUX
        inDY = -ie.dirUY
      }
    }

    let bestEdge = -1
    let bestFwd = true
    let bestTier = -1
    let bestDot = -2

    for (let i = 0; i < degU; i++) {
      const eid = list[i]
      const r = rem[eid]
      if (r === 0) continue
      const e = walkEdges[eid]
      const fwd = e.u === u
      const isBacktrack = eid === inEdge

      let tier: number
      if (isBacktrack) {
        tier = 0
      } else if (!e.isBridge && r === e.mult) {
        tier = 3 // fresh ink edge
      } else if (e.isBridge && r === e.mult) {
        tier = 2 // fresh bridge to explore attached component
      } else if (!e.isBridge) {
        tier = 1 // second traversal of a duplicated ink edge
      } else {
        tier = 0.5 // return bridge
      }

      const outDX = fwd ? e.dirUX : e.dirVX
      const outDY = fwd ? e.dirUY : e.dirVY
      const dot = hasIn ? inDX * outDX + inDY * outDY : 0

      if (tier > bestTier || (tier === bestTier && dot > bestDot)) {
        bestTier = tier
        bestDot = dot
        bestEdge = eid
        bestFwd = fwd
      }
    }

    if (bestEdge === -1) return null
    return { edgeId: bestEdge, fwd: bestFwd }
  }

  while (stackNode.length > 0) {
    const top = stackNode.length - 1
    const u = stackNode[top]
    const inEdge = stackEdge[top]
    const inFwd = stackFwd[top]

    const next = pickNextEdge(u, inEdge, inFwd)
    if (next) {
      const e = walkEdges[next.edgeId]
      rem[next.edgeId]--
      const nextNode = next.fwd ? e.v : e.u
      stackNode.push(nextNode)
      stackEdge.push(next.edgeId)
      stackFwd.push(next.fwd)
    } else {
      stackNode.pop()
      stackEdge.pop()
      stackFwd.pop()
      if (inEdge !== -1) {
        revEdge.push(inEdge)
        revFwd.push(inFwd)
      }
    }
  }

  // 6. Emit final closed polygon vertices & compute ink vs connector lengths
  let maxVerts = 0
  for (let i = 0; i < revEdge.length; i++) {
    maxVerts += walkEdges[revEdge[i]].n
  }

  const buf = new Float32Array(Math.max(2, maxVerts) * 2)
  let outVerts = 0
  let contourLength = 0
  let connectorLength = 0
  let lastX = NaN
  let lastY = NaN

  const pushPoint = (x: number, y: number): void => {
    if (outVerts > 0 && Math.abs(x - lastX) < 1e-6 && Math.abs(y - lastY) < 1e-6) {
      return
    }
    buf[2 * outVerts] = x
    buf[2 * outVerts + 1] = y
    outVerts++
    lastX = x
    lastY = y
  }

  for (let i = revEdge.length - 1; i >= 0; i--) {
    const e = walkEdges[revEdge[i]]
    const fwd = revFwd[i]
    const pts = e.points

    if (e.isBridge) {
      connectorLength += e.length
    } else {
      contourLength += e.length
    }

    if (fwd) {
      for (let k = 0; k < e.n; k++) {
        pushPoint(pts[2 * k], pts[2 * k + 1])
      }
    } else {
      for (let k = e.n - 1; k >= 0; k--) {
        pushPoint(pts[2 * k], pts[2 * k + 1])
      }
    }
  }

  // Avoid duplicating the first vertex at the end (implicit closure)
  if (
    outVerts > 2 &&
    Math.abs(buf[2 * (outVerts - 1)] - buf[0]) < 1e-6 &&
    Math.abs(buf[2 * (outVerts - 1) + 1] - buf[1]) < 1e-6
  ) {
    outVerts--
  }

  // Suppress unused variable lint if totalTraversals is only for sanity
  void totalTraversals

  const points = buf.subarray(0, outVerts * 2)
  const totalLength = contourLength + connectorLength
  return {
    points,
    n: outVerts,
    contourLength,
    connectorLength,
    connectorLengthRatio: totalLength > 0 ? connectorLength / totalLength : 0,
  }
}
