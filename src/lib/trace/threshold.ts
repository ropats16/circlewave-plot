import { computeHistogram, computeOtsu, invertGrayscale } from './preprocess'

export interface ThresholdResult {
  /** Binary foreground mask: 1 = foreground, 0 = background. */
  mask: Uint8Array
  /** Effective grayscale cutoff used (pixels <= cutoff are foreground). */
  cutoff: number
  /** Ink-dark grayscale the cutoff applies to (after invert + flattening). */
  normalized: Uint8Array
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * Flatten uneven paper illumination (e.g. a photographed sketchbook with a
 * shadow gradient) while leaving uniform-background images untouched.
 */
function flattenUnevenBackground(
  gray: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const minDim = Math.min(width, height)
  if (minDim < 64) return gray

  const blockSize = Math.max(16, Math.min(80, Math.round(minDim / 16)))
  const bxCount = Math.ceil(width / blockSize)
  const byCount = Math.ceil(height / blockSize)
  if (bxCount < 3 || byCount < 3) return gray

  const blockBg = new Float32Array(bxCount * byCount)
  const sampleBuf = new Uint8Array(256)
  let lightBlocks = 0
  let sumLight = 0
  let sumLightSq = 0
  let minLight = 255
  let maxLight = 0

  for (let by = 0; by < byCount; by++) {
    const y0 = by * blockSize
    const y1 = Math.min(height, y0 + blockSize)
    for (let bx = 0; bx < bxCount; bx++) {
      const x0 = bx * blockSize
      const x1 = Math.min(width, x0 + blockSize)
      sampleBuf.fill(0)
      let count = 0
      // Stride 2 for fast local 90th-percentile estimate
      for (let y = y0; y < y1; y += 2) {
        const row = y * width
        for (let x = x0; x < x1; x += 2) {
          const v = gray[row + x]
          if (sampleBuf[v] < 255) sampleBuf[v]++
          count++
        }
      }
      const target = Math.floor(count * 0.9)
      let acc = 0
      let p90 = 255
      for (let i = 0; i < 256; i++) {
        acc += sampleBuf[i]
        if (acc > target) {
          p90 = i
          break
        }
      }
      blockBg[by * bxCount + bx] = p90
      if (p90 >= 120) {
        lightBlocks++
        sumLight += p90
        sumLightSq += p90 * p90
        if (p90 < minLight) minLight = p90
        if (p90 > maxLight) maxLight = p90
      }
    }
  }

  const totalBlocks = bxCount * byCount
  if (lightBlocks < totalBlocks * 0.65) return gray

  const meanLight = sumLight / lightBlocks
  const variance = Math.max(0, sumLightSq / lightBlocks - meanLight * meanLight)
  const std = Math.sqrt(variance)

  // Only normalize if background illumination genuinely varies across the page.
  if (std < 14 || maxLight - minLight < 35) return gray

  // Fill any dark (solid-object) blocks with the mean light background so solid
  // shapes are never divided by 0 or turned white.
  const floorBg = Math.max(96, meanLight * 0.65)
  for (let i = 0; i < totalBlocks; i++) {
    if (blockBg[i] < floorBg) blockBg[i] = meanLight
  }

  // Smooth the coarse background grid with a 3x3 box pass.
  const smoothBg = new Float32Array(totalBlocks)
  for (let by = 0; by < byCount; by++) {
    for (let bx = 0; bx < bxCount; bx++) {
      let s = 0
      let c = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = by + dy
        if (ny < 0 || ny >= byCount) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = bx + dx
          if (nx < 0 || nx >= bxCount) continue
          s += blockBg[ny * bxCount + nx]
          c++
        }
      }
      smoothBg[by * bxCount + bx] = s / c
    }
  }

  // Bilinearly interpolate coarse background and normalize.
  const out = new Uint8Array(gray.length)
  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) / blockSize - 0.5
    const y0 = clamp(Math.floor(gy), 0, byCount - 1)
    const y1 = Math.min(byCount - 1, y0 + 1)
    const ty = clamp(gy - y0, 0, 1)
    const row = y * width
    const r0 = y0 * bxCount
    const r1 = y1 * bxCount

    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) / blockSize - 0.5
      const x0 = clamp(Math.floor(gx), 0, bxCount - 1)
      const x1 = Math.min(bxCount - 1, x0 + 1)
      const tx = clamp(gx - x0, 0, 1)

      const b00 = smoothBg[r0 + x0]
      const b10 = smoothBg[r0 + x1]
      const b01 = smoothBg[r1 + x0]
      const b11 = smoothBg[r1 + x1]
      const bg =
        (b00 * (1 - tx) + b10 * tx) * (1 - ty) +
        (b01 * (1 - tx) + b11 * tx) * ty

      const val = Math.round((gray[row + x] * 255) / Math.max(bg, 64))
      out[row + x] = val > 255 ? 255 : val
    }
  }
  return out
}

/**
 * Threshold grayscale image for lineart mode using Otsu biased by `thresholdOpt`.
 * `thresholdOpt` in [0, 1]: default 0.5 = unbiased Otsu; higher keeps fewer /
 * darker-only pixels; lower keeps more pixels.
 */
export function thresholdLineArt(
  gray: Uint8Array,
  width: number,
  height: number,
  thresholdOpt: number,
  invert: boolean,
): ThresholdResult {
  const n = width * height
  const mask = new Uint8Array(n)
  if (n === 0) return { mask, cutoff: 0, normalized: new Uint8Array(0) }

  const effective = invert ? invertGrayscale(gray) : gray
  let min = 255
  let max = 0
  for (let i = 0; i < n; i++) {
    const v = effective[i]
    if (v < min) min = v
    if (v > max) max = v
  }
  // Flat / blank image
  if (max - min < 12) {
    return { mask, cutoff: min, normalized: effective }
  }

  const normalized = flattenUnevenBackground(effective, width, height)
  const hist = computeHistogram(normalized)
  const otsu = inkValleyCutoff(hist, computeOtsu(hist, n).threshold, n)

  // Recompute min/max after optional background normalization
  let normMin = 255
  let normMax = 0
  for (let i = 0; i < 256; i++) {
    if (hist[i] > 0) {
      if (i < normMin) normMin = i
      if (i > normMax) normMax = i
    }
  }

  const t = clamp(thresholdOpt, 0, 1)
  // Piecewise linear around Otsu:
  // t = 0.5 -> otsu; t -> 0 approaches normMax - 1 (more / lighter strokes);
  // t -> 1 approaches normMin (fewer / darker-only strokes).
  let cutoff: number
  if (t <= 0.5) {
    const alpha = (0.5 - t) * 2
    cutoff = Math.round(otsu + alpha * Math.max(0, normMax - 1 - otsu))
  } else {
    const alpha = (t - 0.5) * 2
    cutoff = Math.round(otsu - alpha * Math.max(0, otsu - normMin))
  }
  cutoff = clamp(cutoff, normMin, Math.max(normMin, normMax - 1))

  for (let i = 0; i < n; i++) {
    if (normalized[i] <= cutoff) {
      mask[i] = 1
    }
  }
  return { mask, cutoff, normalized }
}

/**
 * Otsu splits ink from paper, but when the image has a third, mid-tone layer
 * (a grey fill or faded ghost behind the linework), Otsu can land inside that
 * layer's mode. Half of it is then classed as ink, and the noisy blobs with
 * pinholes skeletonize into a mesh of tiny cycles. When the cutoff sits on a
 * dense mode well above the valley on the ink side, move it to the middle of
 * that valley. Clean bimodal histograms (cutoff already in the valley) are
 * left unchanged.
 */
export function inkValleyCutoff(hist: Uint32Array, otsu: number, total: number): number {
  if (otsu <= 0 || total <= 0) return otsu
  const R = 4
  const sm = new Float64Array(256)
  for (let v = 0; v < 256; v++) {
    let s = 0
    let c = 0
    for (let d = -R; d <= R; d++) {
      const j = v + d
      if (j < 0 || j > 255) continue
      s += hist[j]
      c++
    }
    sm[v] = s / c
  }
  let inkPeak = 0
  for (let v = 1; v <= otsu; v++) if (sm[v] > sm[inkPeak]) inkPeak = v
  let valley = inkPeak
  for (let v = inkPeak; v <= otsu; v++) if (sm[v] < sm[valley]) valley = v
  const atOtsu = sm[otsu]
  if (valley >= otsu - R || atOtsu < 4 * sm[valley] || atOtsu < total * 5e-4) return otsu
  // Middle of the flat low region around the valley.
  const ceil = 2 * sm[valley] + 1
  let lo = valley
  let hi = valley
  while (lo - 1 > inkPeak && sm[lo - 1] <= ceil) lo--
  while (hi + 1 < otsu && sm[hi + 1] <= ceil) hi++
  return Math.round((lo + hi) / 2)
}

/**
 * Remove isolated 8-connected foreground specks smaller than `minArea` pixels
 * in-place. Returns counts of removed specks and kept components.
 */
export function removeSpecks(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea: number,
): { removedCount: number; keptComponents: number } {
  const n = width * height
  if (minArea <= 1 || n === 0) {
    return { removedCount: 0, keptComponents: 0 }
  }

  const visited = new Uint8Array(n)
  const queue = new Int32Array(n)
  let removedCount = 0
  let keptComponents = 0

  for (let start = 0; start < n; start++) {
    if (mask[start] === 0 || visited[start] !== 0) continue

    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    while (head < tail) {
      const idx = queue[head++]
      const x = idx % width
      const y = (idx - x) / width

      const yMin = y > 0 ? y - 1 : 0
      const yMax = y + 1 < height ? y + 1 : height - 1
      const xMin = x > 0 ? x - 1 : 0
      const xMax = x + 1 < width ? x + 1 : width - 1

      for (let ny = yMin; ny <= yMax; ny++) {
        const row = ny * width
        for (let nx = xMin; nx <= xMax; nx++) {
          const nIdx = row + nx
          if (mask[nIdx] !== 0 && visited[nIdx] === 0) {
            visited[nIdx] = 1
            queue[tail++] = nIdx
          }
        }
      }
    }

    if (tail < minArea) {
      for (let k = 0; k < tail; k++) {
        mask[queue[k]] = 0
      }
      removedCount++
    } else {
      keptComponents++
    }
  }

  return { removedCount, keptComponents }
}

/**
 * Fill tiny enclosed background holes in-place. Where neighbouring strokes
 * merge, thresholding leaves pinholes between them; thinning turns each into a
 * 1-3px cycle (ladder rungs, micro-loops). Holes are 4-connected background
 * components of at most `maxArea` pixels that do not touch the image border.
 * Returns the number of holes filled.
 */
export function fillSmallHoles(
  mask: Uint8Array,
  width: number,
  height: number,
  maxArea: number,
): number {
  const n = width * height
  if (n === 0 || maxArea < 1) return 0

  // 0 = unvisited, 1 = in current search, 2 = part of a large / border region.
  const state = new Uint8Array(n)
  const queue = new Int32Array(maxArea + 1)
  let filled = 0
  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const start = row + x
      // Every enclosed hole has a pixel whose left neighbour is ink (its
      // leftmost pixel), so only seed there: keeps the scan near the ink.
      if (mask[start] !== 0 || state[start] !== 0 || mask[start - 1] === 0) continue
      let head = 0
      let tail = 0
      let large = false
      queue[tail++] = start
      state[start] = 1
      while (head < tail && !large) {
        const idx = queue[head++]
        const ix = idx % width
        const iy = (idx - ix) / width
        if (ix === 0 || iy === 0 || ix === width - 1 || iy === height - 1) {
          large = true
          break
        }
        const nb0 = idx - 1
        const nb1 = idx + 1
        const nb2 = idx - width
        const nb3 = idx + width
        for (let k = 0; k < 4 && !large; k++) {
          const j = k === 0 ? nb0 : k === 1 ? nb1 : k === 2 ? nb2 : nb3
          if (mask[j] !== 0) continue
          const st = state[j]
          if (st === 1) continue
          if (st === 2 || tail > maxArea - 1) {
            large = true
            break
          }
          state[j] = 1
          queue[tail++] = j
        }
      }
      if (large) {
        for (let k = 0; k < tail; k++) state[queue[k]] = 2
      } else {
        for (let k = 0; k < tail; k++) mask[queue[k]] = 1
        filled++
      }
    }
  }
  return filled
}
