import type { Polyline } from './polylines'

export interface TourOptions {
  /** Time budget in milliseconds for bounded 2-opt refinement. Default 300. */
  timeBudgetMs?: number
}

export interface TourResult {
  /** Interleaved closed polygon [x0, y0, x1, y1, ...] (last connects to first). */
  points: Float32Array
  /** Number of vertices = points.length / 2. */
  n: number
  /** Sum of arc lengths of the traced contours. */
  contourLength: number
  /** Sum of Euclidean lengths of connector jumps between contours. */
  connectorLength: number
  /** connectorLength / (contourLength + connectorLength). */
  connectorLengthRatio: number
}

interface SpatialGrid {
  minX: number
  minY: number
  cellSize: number
  gridW: number
  gridH: number
  head: Int32Array
  next: Int32Array
  entrySeg: Int32Array
  entryEnd: Uint8Array // 0 = start (rev=false), 1 = end (rev=true), 2 = closed loop sample
  entryX: Float32Array
  entryY: Float32Array
}

function buildEndpointGrid(polylines: Polyline[]): SpatialGrid {
  const m = polylines.length
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  let totalEntries = 0
  for (let i = 0; i < m; i++) {
    const p = polylines[i]
    if (p.closed) {
      totalEntries += Math.min(8, p.n)
    } else {
      totalEntries += 2
    }
    // Bounding box from endpoints / sampled vertices
    const step = Math.max(1, Math.floor(p.n / 8))
    for (let k = 0; k < p.n; k += step) {
      const x = p.points[2 * k]
      const y = p.points[2 * k + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const lx = p.points[2 * (p.n - 1)]
    const ly = p.points[2 * (p.n - 1) + 1]
    if (lx < minX) minX = lx
    if (lx > maxX) maxX = lx
    if (ly < minY) minY = ly
    if (ly > maxY) maxY = ly
  }

  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const cellSize = Math.max(4, Math.sqrt((spanX * spanY) / Math.max(1, totalEntries)))
  const gridW = Math.max(1, Math.min(256, Math.ceil(spanX / cellSize) + 1))
  const gridH = Math.max(1, Math.min(256, Math.ceil(spanY / cellSize) + 1))
  const adjCellX = spanX / Math.max(1, gridW - 1)
  const adjCellY = spanY / Math.max(1, gridH - 1)
  const effCell = Math.max(cellSize, adjCellX, adjCellY)

  const head = new Int32Array(gridW * gridH).fill(-1)
  const next = new Int32Array(totalEntries)
  const entrySeg = new Int32Array(totalEntries)
  const entryEnd = new Uint8Array(totalEntries)
  const entryX = new Float32Array(totalEntries)
  const entryY = new Float32Array(totalEntries)

  let eIdx = 0
  const insert = (seg: number, endType: number, x: number, y: number): void => {
    const gx = Math.min(gridW - 1, Math.max(0, Math.floor((x - minX) / effCell)))
    const gy = Math.min(gridH - 1, Math.max(0, Math.floor((y - minY) / effCell)))
    const cell = gy * gridW + gx
    entrySeg[eIdx] = seg
    entryEnd[eIdx] = endType
    entryX[eIdx] = x
    entryY[eIdx] = y
    next[eIdx] = head[cell]
    head[cell] = eIdx
    eIdx++
  }

  for (let i = 0; i < m; i++) {
    const p = polylines[i]
    if (p.closed) {
      const samples = Math.min(8, p.n)
      for (let s = 0; s < samples; s++) {
        const k = Math.floor((s * p.n) / samples)
        insert(i, 2, p.points[2 * k], p.points[2 * k + 1])
      }
    } else {
      insert(i, 0, p.points[0], p.points[1])
      insert(i, 1, p.points[2 * (p.n - 1)], p.points[2 * (p.n - 1) + 1])
    }
  }

  return {
    minX,
    minY,
    cellSize: effCell,
    gridW,
    gridH,
    head,
    next,
    entrySeg,
    entryEnd,
    entryX,
    entryY,
  }
}

function findClosestVertex(poly: Polyline, tx: number, ty: number): number {
  let best = 0
  let bestD2 = Infinity
  const pts = poly.points
  for (let i = 0; i < poly.n; i++) {
    const dx = pts[2 * i] - tx
    const dy = pts[2 * i + 1] - ty
    const d2 = dx * dx + dy * dy
    if (d2 < bestD2) {
      bestD2 = d2
      best = i
    }
  }
  return best
}

function findBestLoopEntry(
  poly: Polyline,
  prevX: number,
  prevY: number,
  nextX: number,
  nextY: number,
): number {
  let best = 0
  let bestCost = Infinity
  const pts = poly.points
  for (let i = 0; i < poly.n; i++) {
    const vx = pts[2 * i]
    const vy = pts[2 * i + 1]
    const cost = Math.hypot(vx - prevX, vy - prevY) + Math.hypot(vx - nextX, vy - nextY)
    if (cost < bestCost) {
      bestCost = cost
      best = i
    }
  }
  return best
}

function findNearestUnvisited(
  grid: SpatialGrid,
  visited: Uint8Array,
  cx: number,
  cy: number,
): { seg: number; rev: boolean } {
  const gx0 = Math.min(
    grid.gridW - 1,
    Math.max(0, Math.floor((cx - grid.minX) / grid.cellSize)),
  )
  const gy0 = Math.min(
    grid.gridH - 1,
    Math.max(0, Math.floor((cy - grid.minY) / grid.cellSize)),
  )

  const maxRing = Math.max(
    gx0,
    grid.gridW - 1 - gx0,
    gy0,
    grid.gridH - 1 - gy0,
  )

  let bestSeg = -1
  let bestRev = false
  let bestD2 = Infinity

  const checkCell = (gx: number, gy: number): void => {
    let e = grid.head[gy * grid.gridW + gx]
    while (e !== -1) {
      const seg = grid.entrySeg[e]
      if (visited[seg] === 0) {
        const dx = grid.entryX[e] - cx
        const dy = grid.entryY[e] - cy
        const d2 = dx * dx + dy * dy
        if (d2 < bestD2) {
          bestD2 = d2
          bestSeg = seg
          bestRev = grid.entryEnd[e] === 1
        }
      }
      e = grid.next[e]
    }
  }

  for (let r = 0; r <= maxRing; r++) {
    // Lower bound on distance to any cell at Chebyshev ring r
    if (bestSeg !== -1 && r > 1) {
      const minRingDist = (r - 1) * grid.cellSize
      if (minRingDist * minRingDist >= bestD2) break
    }

    if (r === 0) {
      checkCell(gx0, gy0)
      continue
    }

    const xMin = Math.max(0, gx0 - r)
    const xMax = Math.min(grid.gridW - 1, gx0 + r)

    // Top and bottom rows of ring
    if (gy0 - r >= 0) {
      for (let gx = xMin; gx <= xMax; gx++) checkCell(gx, gy0 - r)
    }
    if (gy0 + r < grid.gridH) {
      for (let gx = xMin; gx <= xMax; gx++) checkCell(gx, gy0 + r)
    }
    // Left and right columns (excluding corners already visited)
    const yInnerMin = Math.max(0, gy0 - r + 1)
    const yInnerMax = Math.min(grid.gridH - 1, gy0 + r - 1)
    if (gx0 - r >= 0) {
      for (let gy = yInnerMin; gy <= yInnerMax; gy++) checkCell(gx0 - r, gy)
    }
    if (gx0 + r < grid.gridW) {
      for (let gy = yInnerMin; gy <= yInnerMax; gy++) checkCell(gx0 + r, gy)
    }
  }

  return { seg: bestSeg, rev: bestRev }
}

/**
 * Connect all polylines into ONE closed tour using:
 * 1. Spatial-grid-accelerated greedy nearest-endpoint chaining with segment reversal
 * 2. Bounded 2-opt (with sub-range reversal + 1-opt segment flipping, time-boxed ~300ms)
 * 3. Optimal entry-vertex rotation for closed loops
 */
export function buildClosedTour(
  polylines: Polyline[],
  options: TourOptions = {},
): TourResult {
  const m = polylines.length
  if (m === 0) {
    return {
      points: new Float32Array(0),
      n: 0,
      contourLength: 0,
      connectorLength: 0,
      connectorLengthRatio: 0,
    }
  }

  // Single polyline fast path
  if (m === 1) {
    const p = polylines[0]
    const pts = new Float32Array(p.points)
    if (p.closed) {
      return {
        points: pts,
        n: p.n,
        contourLength: p.length,
        connectorLength: 0,
        connectorLengthRatio: 0,
      }
    }
    const closingJump = Math.hypot(
      pts[2 * (p.n - 1)] - pts[0],
      pts[2 * (p.n - 1) + 1] - pts[1],
    )
    const total = p.length + closingJump
    return {
      points: pts,
      n: p.n,
      contourLength: p.length,
      connectorLength: closingJump,
      connectorLengthRatio: total > 0 ? closingJump / total : 0,
    }
  }

  const timeBudgetMs = options.timeBudgetMs ?? 300

  // Start greedy chaining at the longest polyline
  let startIdx = 0
  let maxLen = -1
  for (let i = 0; i < m; i++) {
    if (polylines[i].length > maxLen) {
      maxLen = polylines[i].length
      startIdx = i
    }
  }

  const order = new Int32Array(m)
  const rev = new Uint8Array(m)
  const loopEntry = new Int32Array(m)
  const visited = new Uint8Array(m)

  const grid = buildEndpointGrid(polylines)

  order[0] = startIdx
  rev[0] = 0
  visited[startIdx] = 1
  const firstPoly = polylines[startIdx]
  let cx = firstPoly.closed
    ? firstPoly.points[0]
    : firstPoly.points[2 * (firstPoly.n - 1)]
  let cy = firstPoly.closed
    ? firstPoly.points[1]
    : firstPoly.points[2 * (firstPoly.n - 1) + 1]

  for (let step = 1; step < m; step++) {
    const next = findNearestUnvisited(grid, visited, cx, cy)
    let seg = next.seg
    let isRev = next.rev

    if (seg === -1) {
      // Fallback safety (should not happen)
      for (let i = 0; i < m; i++) {
        if (visited[i] === 0) {
          seg = i
          isRev = false
          break
        }
      }
    }

    visited[seg] = 1
    order[step] = seg
    const p = polylines[seg]
    if (p.closed) {
      const k = findClosestVertex(p, cx, cy)
      loopEntry[seg] = k
      rev[step] = 0
      cx = p.points[2 * k]
      cy = p.points[2 * k + 1]
    } else {
      rev[step] = isRev ? 1 : 0
      if (isRev) {
        cx = p.points[0]
        cy = p.points[1]
      } else {
        cx = p.points[2 * (p.n - 1)]
        cy = p.points[2 * (p.n - 1) + 1]
      }
    }
  }

  // Helper arrays for fast O(1) endpoint access in current tour order
  const sx = new Float32Array(m)
  const sy = new Float32Array(m)
  const ex = new Float32Array(m)
  const ey = new Float32Array(m)

  const syncEndpoints = (): void => {
    for (let i = 0; i < m; i++) {
      const seg = order[i]
      const p = polylines[seg]
      if (p.closed) {
        const k = loopEntry[seg]
        const x = p.points[2 * k]
        const y = p.points[2 * k + 1]
        sx[i] = x
        sy[i] = y
        ex[i] = x
        ey[i] = y
      } else if (rev[i] === 0) {
        sx[i] = p.points[0]
        sy[i] = p.points[1]
        ex[i] = p.points[2 * (p.n - 1)]
        ey[i] = p.points[2 * (p.n - 1) + 1]
      } else {
        sx[i] = p.points[2 * (p.n - 1)]
        sy[i] = p.points[2 * (p.n - 1) + 1]
        ex[i] = p.points[0]
        ey[i] = p.points[1]
      }
    }
  }

  const refineClosedLoops = (): void => {
    for (let pass = 0; pass < 2; pass++) {
      let moved = false
      for (let i = 0; i < m; i++) {
        const seg = order[i]
        const p = polylines[seg]
        if (!p.closed) continue
        const prevIdx = (i - 1 + m) % m
        const nextIdx = (i + 1) % m
        const bestK = findBestLoopEntry(
          p,
          ex[prevIdx],
          ey[prevIdx],
          sx[nextIdx],
          sy[nextIdx],
        )
        if (bestK !== loopEntry[seg]) {
          loopEntry[seg] = bestK
          const x = p.points[2 * bestK]
          const y = p.points[2 * bestK + 1]
          sx[i] = x
          sy[i] = y
          ex[i] = x
          ey[i] = y
          moved = true
        }
      }
      if (!moved) break
    }
  }

  syncEndpoints()
  refineClosedLoops()

  // Bounded 2-opt + 1-opt segment-flip refinement (time-boxed)
  if (m >= 2 && timeBudgetMs > 0) {
    const tStart = performance.now()
    const deadline = tStart + timeBudgetMs
    const eps = 1e-5
    let improved = true

    while (improved && performance.now() < deadline) {
      improved = false

      // 1-opt: flip individual open segments if it shortens adjacent connectors
      for (let i = 0; i < m; i++) {
        const seg = order[i]
        if (polylines[seg].closed) continue
        const prev = (i - 1 + m) % m
        const next = (i + 1) % m
        const oldCost =
          Math.hypot(ex[prev] - sx[i], ey[prev] - sy[i]) +
          Math.hypot(ex[i] - sx[next], ey[i] - sy[next])
        const newCost =
          Math.hypot(ex[prev] - ex[i], ey[prev] - ey[i]) +
          Math.hypot(sx[i] - sx[next], sy[i] - sy[next])
        if (newCost + eps < oldCost) {
          rev[i] = rev[i] === 0 ? 1 : 0
          const tx = sx[i]
          const ty = sy[i]
          sx[i] = ex[i]
          sy[i] = ey[i]
          ex[i] = tx
          ey[i] = ty
          improved = true
        }
      }

      // 2-opt: reverse sub-range [i+1 .. j] (reversing both order and segment directions)
      if (m >= 4) {
        for (let i = 0; i < m - 1; i++) {
          if ((i & 15) === 0 && performance.now() >= deadline) break
          const iNext = i + 1
          const eix = ex[i]
          const eiy = ey[i]
          let d1 = Math.hypot(eix - sx[iNext], eiy - sy[iNext])
          const maxJ = i === 0 ? m - 2 : m - 1

          for (let j = i + 2; j <= maxJ; j++) {
            const jNext = (j + 1) % m
            const oldCost = d1 + Math.hypot(ex[j] - sx[jNext], ey[j] - sy[jNext])
            const newCost =
              Math.hypot(eix - ex[j], eiy - ey[j]) +
              Math.hypot(sx[iNext] - sx[jNext], sy[iNext] - sy[jNext])

            if (newCost + eps < oldCost) {
              // Reverse order[i+1..j] and flip each segment inside
              let lo = iNext
              let hi = j
              while (lo < hi) {
                const tmpOrd = order[lo]
                order[lo] = order[hi]
                order[hi] = tmpOrd

                const tmpRev = rev[lo]
                rev[lo] = rev[hi] === 0 ? 1 : 0
                rev[hi] = tmpRev === 0 ? 1 : 0

                // Swap and flip endpoints
                const loSx = sx[lo]
                const loSy = sy[lo]
                const loEx = ex[lo]
                const loEy = ey[lo]
                sx[lo] = ex[hi]
                sy[lo] = ey[hi]
                ex[lo] = sx[hi]
                ey[lo] = sy[hi]
                sx[hi] = loEx
                sy[hi] = loEy
                ex[hi] = loSx
                ey[hi] = loSy

                lo++
                hi--
              }
              if (lo === hi) {
                rev[lo] = rev[lo] === 0 ? 1 : 0
                const tx = sx[lo]
                const ty = sy[lo]
                sx[lo] = ex[lo]
                sy[lo] = ey[lo]
                ex[lo] = tx
                ey[lo] = ty
              }

              d1 = Math.hypot(eix - sx[iNext], eiy - sy[iNext])
              improved = true
            }
          }
        }
      }
    }
  }

  // Final closed-loop entry optimization against the finalized tour order
  refineClosedLoops()

  // Assemble the single closed polygon
  let maxVertices = 0
  for (let i = 0; i < m; i++) {
    const p = polylines[order[i]]
    maxVertices += p.closed ? p.n + 1 : p.n
  }

  const buf = new Float32Array(maxVertices * 2)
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

  for (let i = 0; i < m; i++) {
    const seg = order[i]
    const p = polylines[seg]
    const pts = p.points

    // Account for connector from previous segment exit to this segment entry
    if (i > 0) {
      connectorLength += Math.hypot(sx[i] - ex[i - 1], sy[i] - ey[i - 1])
    }
    contourLength += p.length

    if (p.closed) {
      const entry = loopEntry[seg]
      for (let k = 0; k < p.n; k++) {
        const idx = (entry + k) % p.n
        pushPoint(pts[2 * idx], pts[2 * idx + 1])
      }
      // Return to loop entry to close the loop before jumping to the next contour
      pushPoint(pts[2 * entry], pts[2 * entry + 1])
    } else if (rev[i] === 0) {
      for (let k = 0; k < p.n; k++) {
        pushPoint(pts[2 * k], pts[2 * k + 1])
      }
    } else {
      for (let k = p.n - 1; k >= 0; k--) {
        pushPoint(pts[2 * k], pts[2 * k + 1])
      }
    }
  }

  // Closing connector from last segment exit back to first segment entry
  connectorLength += Math.hypot(sx[0] - ex[m - 1], sy[0] - ey[m - 1])

  // Avoid duplicating the first vertex at the very end (implicit closure)
  if (
    outVerts > 2 &&
    Math.abs(buf[2 * (outVerts - 1)] - buf[0]) < 1e-6 &&
    Math.abs(buf[2 * (outVerts - 1) + 1] - buf[1]) < 1e-6
  ) {
    outVerts--
  }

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
