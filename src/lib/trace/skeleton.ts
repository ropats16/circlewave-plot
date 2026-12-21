import { removeSpecks } from './threshold'

const SQRT2 = Math.SQRT2
const INF_DIST = 1e9

// Precompute 256-entry lookup tables for Zhang-Suen sub-iterations 1 and 2,
// plus topology-preserving redundant L-corner removal.
// Bit layout: 0:N(P2), 1:NE(P3), 2:E(P4), 3:SE(P5), 4:S(P6), 5:SW(P7), 6:W(P8), 7:NW(P9)
const ZS_SUB1 = new Uint8Array(256)
const ZS_SUB2 = new Uint8Array(256)
const L_CORNER = new Uint8Array(256)

for (let code = 0; code < 256; code++) {
  const p2 = (code >> 0) & 1
  const p3 = (code >> 1) & 1
  const p4 = (code >> 2) & 1
  const p5 = (code >> 3) & 1
  const p6 = (code >> 4) & 1
  const p7 = (code >> 5) & 1
  const p8 = (code >> 6) & 1
  const p9 = (code >> 7) & 1

  const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
  let a = 0
  for (let i = 0; i < 8; i++) {
    if (((code >> i) & 1) === 0 && ((code >> ((i + 1) & 7)) & 1) === 1) {
      a++
    }
  }

  if (a === 1 && b >= 2 && b <= 6) {
    if ((p2 & p4 & p6) === 0 && (p4 & p6 & p8) === 0) {
      ZS_SUB1[code] = 1
    }
    if ((p2 & p4 & p8) === 0 && (p2 & p6 & p8) === 0) {
      ZS_SUB2[code] = 1
    }
  }

  if (
    (p2 && p4 && !p6 && !p7 && !p8) ||
    (p4 && p6 && !p8 && !p9 && !p2) ||
    (p6 && p8 && !p2 && !p3 && !p4) ||
    (p8 && p2 && !p4 && !p5 && !p6)
  ) {
    L_CORNER[code] = 1
  }
}

/**
 * Two-pass Chamfer (1, sqrt(2)) distance transform.
 * Computes approximate Euclidean distance from each pixel where `mask[i] === targetVal`
 * to the nearest pixel where `mask[i] !== targetVal` (image exterior is treated as
 * `!targetVal` when `borderIsZero` is true).
 */
export function chamferDistance(
  mask: Uint8Array,
  width: number,
  height: number,
  targetVal = 1,
  borderIsZero = true,
): Float32Array {
  const n = width * height
  const dist = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    dist[i] = mask[i] === targetVal ? INF_DIST : 0
  }

  if (borderIsZero && width > 0 && height > 0) {
    for (let x = 0; x < width; x++) {
      if (dist[x] > 1) dist[x] = 1
      const bot = (height - 1) * width + x
      if (dist[bot] > 1) dist[bot] = 1
    }
    for (let y = 0; y < height; y++) {
      const left = y * width
      if (dist[left] > 1) dist[left] = 1
      const right = left + width - 1
      if (dist[right] > 1) dist[right] = 1
    }
  }

  // Forward pass (top-left to bottom-right)
  for (let y = 0; y < height; y++) {
    const row = y * width
    const rowUp = row - width
    for (let x = 0; x < width; x++) {
      const idx = row + x
      let d = dist[idx]
      if (d === 0) continue
      if (x > 0) {
        const v = dist[idx - 1] + 1
        if (v < d) d = v
      }
      if (y > 0) {
        const v = dist[rowUp + x] + 1
        if (v < d) d = v
        if (x > 0) {
          const vd = dist[rowUp + x - 1] + SQRT2
          if (vd < d) d = vd
        }
        if (x + 1 < width) {
          const vd = dist[rowUp + x + 1] + SQRT2
          if (vd < d) d = vd
        }
      }
      dist[idx] = d
    }
  }

  // Backward pass (bottom-right to top-left)
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width
    const rowDn = row + width
    for (let x = width - 1; x >= 0; x--) {
      const idx = row + x
      let d = dist[idx]
      if (d === 0) continue
      if (x + 1 < width) {
        const v = dist[idx + 1] + 1
        if (v < d) d = v
      }
      if (y + 1 < height) {
        const v = dist[rowDn + x] + 1
        if (v < d) d = v
        if (x + 1 < width) {
          const vd = dist[rowDn + x + 1] + SQRT2
          if (vd < d) d = vd
        }
        if (x > 0) {
          const vd = dist[rowDn + x - 1] + SQRT2
          if (vd < d) d = vd
        }
      }
      dist[idx] = d
    }
  }

  return dist
}

/**
 * Hollow out truly large solid filled regions (e.g. filled squares, circles,
 * solid silhouettes) into a 2px boundary shell so skeletonization traces their
 * outline instead of collapsing them to a point, while leaving thin and medium
 * strokes untouched so parallel lines never merge into hollowed blobs.
 */
export function hollowSolidInteriors(
  mask: Uint8Array,
  width: number,
  height: number,
  radiusOverride?: number,
): Uint8Array {
  const out = new Uint8Array(mask)
  const n = width * height
  if (n === 0) return out

  const minDim = Math.min(width, height)
  // Thickness threshold relative to image size: strokes up to ~2*radius px thick
  // skeletonize directly to a 1px centerline without hollowing.
  const radius =
    radiusOverride ?? Math.max(6, Math.round(minDim * 0.022))
  // Area threshold relative to image size: only hollow genuinely large solid cores.
  const minCoreArea =
    radiusOverride !== undefined ? 9 : Math.max(16, Math.round(n * 0.0015))

  const dt = chamferDistance(mask, width, height, 1, true)
  const core = new Uint8Array(n)
  let coreCount = 0
  for (let i = 0; i < n; i++) {
    if (dt[i] > radius) {
      core[i] = 1
      coreCount++
    }
  }
  if (coreCount < minCoreArea) return out

  // Drop small cores (e.g. dense stroke junctions or small filled accents).
  removeSpecks(core, width, height, minCoreArea)

  let remainingCore = 0
  for (let i = 0; i < n; i++) {
    if (core[i] !== 0) {
      remainingCore = 1
      break
    }
  }
  if (remainingCore === 0) return out

  // Distance from every pixel to the surviving solid core (0 on core pixels).
  const distToCore = chamferDistance(core, width, height, 0, false)
  const dilateLimit = Math.max(1, radius - 1.5)

  for (let i = 0; i < n; i++) {
    if (out[i] !== 0 && distToCore[i] <= dilateLimit && dt[i] > 1.5) {
      out[i] = 0
    }
  }
  return out
}

function neighborCode(
  img: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  const row = y * width
  const hasN = y > 0
  const hasS = y + 1 < height
  const hasW = x > 0
  const hasE = x + 1 < width

  let code = 0
  if (hasN) {
    const rN = row - width
    if (img[rN + x]) code |= 1
    if (hasE && img[rN + x + 1]) code |= 2
    if (hasW && img[rN + x - 1]) code |= 128
  }
  if (hasE && img[row + x + 1]) code |= 4
  if (hasS) {
    const rS = row + width
    if (hasE && img[rS + x + 1]) code |= 8
    if (img[rS + x]) code |= 16
    if (hasW && img[rS + x - 1]) code |= 32
  }
  if (hasW && img[row + x - 1]) code |= 64
  return code
}

function neighborCodeInterior(img: Uint8Array, idx: number, width: number): number {
  const rN = idx - width
  const rS = idx + width
  return (
    (img[rN] ? 1 : 0) |
    (img[rN + 1] ? 2 : 0) |
    (img[idx + 1] ? 4 : 0) |
    (img[rS + 1] ? 8 : 0) |
    (img[rS] ? 16 : 0) |
    (img[rS - 1] ? 32 : 0) |
    (img[idx - 1] ? 64 : 0) |
    (img[rN - 1] ? 128 : 0)
  )
}

/**
 * Zhang-Suen morphological thinning to a 1-pixel-wide skeleton, accelerated
 * with a compact active foreground list and 256-entry lookup tables, followed
 * by a topology-preserving pass that removes redundant 3-cycle L-corners.
 */
export function zhangSuenThin(
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const n = width * height
  const img = new Uint8Array(n)
  let activeLen = 0
  for (let i = 0; i < n; i++) {
    if (mask[i] !== 0) {
      img[i] = 1
      activeLen++
    }
  }
  if (activeLen === 0 || width < 2 || height < 2) return img

  let active = new Int32Array(activeLen)
  let nextActive = new Int32Array(activeLen)
  const toDelete = new Int32Array(activeLen)
  let k = 0
  for (let i = 0; i < n; i++) {
    if (img[i] !== 0) active[k++] = i
  }

  const w1 = width - 1
  const h1 = height - 1

  let changed = true
  while (changed && activeLen > 0) {
    changed = false

    for (let sub = 0; sub < 2; sub++) {
      const lut = sub === 0 ? ZS_SUB1 : ZS_SUB2
      let delCount = 0
      let nextLen = 0

      for (let i = 0; i < activeLen; i++) {
        const idx = active[i]
        const x = idx % width
        const y = (idx - x) / width
        const code =
          x > 0 && x < w1 && y > 0 && y < h1
            ? neighborCodeInterior(img, idx, width)
            : neighborCode(img, x, y, width, height)

        if (lut[code] !== 0) {
          toDelete[delCount++] = idx
        } else {
          nextActive[nextLen++] = idx
        }
      }

      if (delCount > 0) {
        changed = true
        for (let i = 0; i < delCount; i++) {
          img[toDelete[i]] = 0
        }
        const tmp = active
        active = nextActive
        nextActive = tmp
        activeLen = nextLen
      }
    }
  }

  // Sequential pass to remove redundant L-corners (eliminates 3-cycle triangles
  // and diagonal staircase artifacts without ever breaking 8-connectivity).
  for (let i = 0; i < activeLen; i++) {
    const idx = active[i]
    if (img[idx] === 0) continue
    const x = idx % width
    const y = (idx - x) / width
    const code =
      x > 0 && x < w1 && y > 0 && y < h1
        ? neighborCodeInterior(img, idx, width)
        : neighborCode(img, x, y, width, height)
    if (L_CORNER[code] !== 0) {
      img[idx] = 0
    }
  }

  return img
}
