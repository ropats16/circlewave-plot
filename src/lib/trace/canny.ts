function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * Separable 1D Gaussian blur on an 8-bit grayscale buffer.
 */
export function gaussianBlur(
  gray: Uint8Array,
  width: number,
  height: number,
  sigma = 1.4,
): Float32Array {
  const n = width * height
  const temp = new Float32Array(n)
  const out = new Float32Array(n)
  if (n === 0) return out

  const radius = Math.max(1, Math.ceil(sigma * 2.5))
  const kLen = radius * 2 + 1
  const kernel = new Float32Array(kLen)
  const denom = 2 * sigma * sigma
  let sum = 0
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / denom)
    kernel[i + radius] = w
    sum += w
  }
  for (let i = 0; i < kLen; i++) kernel[i] /= sum

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      let acc = 0
      for (let k = -radius; k <= radius; k++) {
        const sx = clamp(x + k, 0, width - 1)
        acc += gray[row + sx] * kernel[k + radius]
      }
      temp[row + x] = acc
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      let acc = 0
      for (let k = -radius; k <= radius; k++) {
        const sy = clamp(y + k, 0, height - 1)
        acc += temp[sy * width + x] * kernel[k + radius]
      }
      out[row + x] = acc
    }
  }

  return out
}

/**
 * Canny edge detector: Gaussian blur -> Sobel gradients -> 4-direction
 * non-maximum suppression -> adaptive hysteresis thresholding.
 * `thresholdOpt` in [0, 1]: higher keeps fewer edges (default 0.5).
 */
export function cannyEdges(
  gray: Uint8Array,
  width: number,
  height: number,
  thresholdOpt: number,
): Uint8Array {
  const n = width * height
  const edges = new Uint8Array(n)
  if (width < 3 || height < 3) return edges

  const blurred = gaussianBlur(gray, width, height, 1.4)
  const mag = new Float32Array(n)
  // Quantized direction: 0 = 0deg (E-W), 1 = 45deg (NE-SW), 2 = 90deg (N-S), 3 = 135deg (NW-SE)
  const dir = new Uint8Array(n)
  let maxMag = 0

  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    const rowUp = row - width
    const rowDn = row + width
    for (let x = 1; x < width - 1; x++) {
      const tl = blurred[rowUp + x - 1]
      const tc = blurred[rowUp + x]
      const tr = blurred[rowUp + x + 1]
      const ml = blurred[row + x - 1]
      const mr = blurred[row + x + 1]
      const bl = blurred[rowDn + x - 1]
      const bc = blurred[rowDn + x]
      const br = blurred[rowDn + x + 1]

      // Normalized Sobel (range ~0..255 for 0..255 step edge)
      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * 0.25
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * 0.25
      const m = Math.hypot(gx, gy)
      const idx = row + x
      mag[idx] = m
      if (m > maxMag) maxMag = m

      // Quantize angle into 4 bins using tan(22.5°) = 0.41421356, tan(67.5°) = 2.41421356
      const agx = Math.abs(gx)
      const agy = Math.abs(gy)
      if (agy <= agx * 0.41421356) {
        dir[idx] = 0
      } else if (agy >= agx * 2.41421356) {
        dir[idx] = 2
      } else {
        // Same sign -> gradient along SE-NW (compare NE/SW? Wait: gy/gx > 0 means down-right in y-down coords)
        dir[idx] = gx * gy > 0 ? 3 : 1
      }
    }
  }

  // Reject flat / pure low-amplitude noise images
  if (maxMag < 6) return edges

  // Non-maximum suppression + histogram of magnitudes for adaptive thresholding
  const nms = new Float32Array(n)
  const hist = new Uint32Array(256)
  const invScale = 255 / Math.max(maxMag, 1e-6)

  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x
      const m = mag[idx]
      const bin = Math.min(255, Math.floor(m * invScale))
      hist[bin]++
      if (m === 0) continue

      let n1 = 0
      let n2 = 0
      switch (dir[idx]) {
        case 0: // horizontal gradient -> compare left/right
          n1 = mag[idx - 1]
          n2 = mag[idx + 1]
          break
        case 1: // +45 / -45 (gx*gy < 0, y down -> NE / SW)
          n1 = mag[idx - width + 1]
          n2 = mag[idx + width - 1]
          break
        case 2: // vertical gradient -> compare up/down
          n1 = mag[idx - width]
          n2 = mag[idx + width]
          break
        case 3: // gx*gy > 0, y down -> NW / SE
          n1 = mag[idx - width - 1]
          n2 = mag[idx + width + 1]
          break
      }

      if (m >= n1 && m >= n2) {
        nms[idx] = m
      }
    }
  }

  // Compute 96th percentile of gradient magnitudes across interior pixels
  const interiorCount = (width - 2) * (height - 2)
  const target96 = Math.floor(interiorCount * 0.96)
  let acc = 0
  let p96 = maxMag * 0.5
  for (let i = 0; i < 256; i++) {
    acc += hist[i]
    if (acc > target96) {
      p96 = (i / 255) * maxMag
      break
    }
  }

  const t = clamp(thresholdOpt, 0, 1)
  const baseHigh = Math.max(10, Math.min(maxMag * 0.55, 0.45 * p96 + 16))
  // t=0.5 -> 1.0x, t=1.0 -> 3.5x (fewer edges), t=0.0 -> 0.28x (more edges)
  const factor = Math.pow(3.5, (t - 0.5) * 2)
  const high = clamp(baseHigh * factor, 3, maxMag * 0.92)
  const low = high * 0.4

  // Hysteresis BFS starting from strong edges
  const queue = new Int32Array(n)
  let head = 0
  let tail = 0

  for (let y = 1; y < height - 1; y++) {
    const row = y * width
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x
      if (nms[idx] >= high) {
        edges[idx] = 1
        queue[tail++] = idx
      }
    }
  }

  while (head < tail) {
    const idx = queue[head++]
    const x = idx % width
    const y = (idx - x) / width

    const yMin = y > 1 ? y - 1 : 1
    const yMax = y + 1 < height - 1 ? y + 1 : height - 2
    const xMin = x > 1 ? x - 1 : 1
    const xMax = x + 1 < width - 1 ? x + 1 : width - 2

    for (let ny = yMin; ny <= yMax; ny++) {
      const row = ny * width
      for (let nx = xMin; nx <= xMax; nx++) {
        const nIdx = row + nx
        if (edges[nIdx] === 0 && nms[nIdx] >= low) {
          edges[nIdx] = 1
          queue[tail++] = nIdx
        }
      }
    }
  }

  return edges
}
