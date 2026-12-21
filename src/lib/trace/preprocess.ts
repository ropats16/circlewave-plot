import type { TraceMode } from '../types'

export interface ImageStats {
  histogram: Uint32Array
  min: number
  max: number
  p5: number
  p95: number
  dynamicRange: number
  contrast: number
  nearWhiteFrac: number
  nearBlackFrac: number
  extremeFrac: number
  midtoneFrac: number
  otsuThreshold: number
  otsuSeparability: number
  lowContrast: boolean
}

/**
 * Convert RGBA pixel buffer to 8-bit luminance grayscale, compositing any
 * transparency onto solid white (#ffffff) first.
 */
export function rgbaToGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const n = width * height
  const gray = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const o = i << 2
    let r = rgba[o]
    let g = rgba[o + 1]
    let b = rgba[o + 2]
    const a = rgba[o + 3]
    if (a < 255) {
      const invA = 255 - a
      r = ((r * a + 255 * invA + 127) / 255) | 0
      g = ((g * a + 255 * invA + 127) / 255) | 0
      b = ((b * a + 255 * invA + 127) / 255) | 0
    }
    // Rec.709 luminance: 0.2126 R + 0.7152 G + 0.0722 B
    gray[i] = (54 * r + 183 * g + 19 * b + 128) >> 8
  }
  return gray
}

/** Invert an 8-bit grayscale buffer (255 - v). */
export function invertGrayscale(gray: Uint8Array): Uint8Array {
  const out = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) {
    out[i] = 255 - gray[i]
  }
  return out
}

/** Compute 256-bin intensity histogram. */
export function computeHistogram(gray: Uint8Array): Uint32Array {
  const hist = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) {
    hist[gray[i]]++
  }
  return hist
}

/**
 * Classic Otsu's threshold selection with tie-plateau midpoint handling so
 * clean bimodal images (e.g. pure 0 and 255) choose the midpoint rather than 0.
 * Returns cutoff in [0, 255] and separability eta = sigma_B^2 / sigma_T^2 in [0, 1].
 */
export function computeOtsu(hist: Uint32Array, totalPixels: number): {
  threshold: number
  separability: number
} {
  if (totalPixels <= 0) return { threshold: 128, separability: 0 }

  let totalSum = 0
  for (let i = 0; i < 256; i++) {
    totalSum += i * hist[i]
  }
  const meanTotal = totalSum / totalPixels

  let totalVar = 0
  for (let i = 0; i < 256; i++) {
    if (hist[i] > 0) {
      const d = i - meanTotal
      totalVar += hist[i] * d * d
    }
  }
  if (totalVar <= 1e-12) {
    return { threshold: Math.round(meanTotal), separability: 0 }
  }

  let w0 = 0
  let sum0 = 0
  let bestVar = -1
  let bestFirst = 128
  let bestLast = 128

  for (let t = 0; t < 255; t++) {
    w0 += hist[t]
    if (w0 === 0) continue
    const w1 = totalPixels - w0
    if (w1 === 0) break

    sum0 += t * hist[t]
    const mu0 = sum0 / w0
    const mu1 = (totalSum - sum0) / w1
    const diff = mu0 - mu1
    const betweenVar = w0 * w1 * diff * diff

    // Group ties within tiny relative epsilon so flat plateaus center cleanly.
    const eps = bestVar * 1e-9 + 1e-9
    if (betweenVar > bestVar + eps) {
      bestVar = betweenVar
      bestFirst = t
      bestLast = t
    } else if (Math.abs(betweenVar - bestVar) <= eps) {
      bestLast = t
    }
  }

  const threshold = Math.round((bestFirst + bestLast) * 0.5)
  const separability = Math.min(1, bestVar / (totalPixels * totalVar))
  return { threshold, separability }
}

/** Compute summary histogram statistics for mode detection and diagnostics. */
export function analyzeImage(gray: Uint8Array): ImageStats {
  const n = gray.length
  const hist = computeHistogram(gray)

  let min = 255
  let max = 0
  for (let i = 0; i < 256; i++) {
    if (hist[i] > 0) {
      if (i < min) min = i
      if (i > max) max = i
    }
  }
  if (n === 0) {
    min = 0
    max = 0
  }

  const target5 = Math.floor(n * 0.05)
  const target95 = Math.floor(n * 0.95)
  let cum = 0
  let p5 = min
  let p95 = max
  let found5 = false
  let found95 = false
  for (let i = 0; i < 256; i++) {
    cum += hist[i]
    if (!found5 && cum > target5) {
      p5 = i
      found5 = true
    }
    if (!found95 && cum > target95) {
      p95 = i
      found95 = true
      break
    }
  }

  let nearWhite = 0
  let nearBlack = 0
  let extreme = 0
  let midtone = 0
  for (let i = 0; i < 256; i++) {
    const c = hist[i]
    if (i >= 225) nearWhite += c
    if (i <= 30) nearBlack += c
    if (i <= 45 || i >= 210) extreme += c
    else midtone += c
  }

  const invN = n > 0 ? 1 / n : 0
  const nearWhiteFrac = nearWhite * invN
  const nearBlackFrac = nearBlack * invN
  const extremeFrac = extreme * invN
  const midtoneFrac = midtone * invN

  const { threshold: otsuThreshold, separability: otsuSeparability } = computeOtsu(hist, n)
  const dynamicRange = max - min
  const contrast = p95 - p5
  // Sparse lineart has p95-p5 == 0 despite full dynamicRange (255), so only
  // mark lowContrast if dynamicRange is small OR a midtone-heavy photo is hazy.
  const lowContrast = dynamicRange < 30 || (midtoneFrac > 0.5 && contrast < 35)

  return {
    histogram: hist,
    min,
    max,
    p5,
    p95,
    dynamicRange,
    contrast,
    nearWhiteFrac,
    nearBlackFrac,
    extremeFrac,
    midtoneFrac,
    otsuThreshold,
    otsuSeparability,
    lowContrast,
  }
}

/**
 * Resolve 'auto' mode into 'lineart' or 'photo' using histogram bimodality,
 * near-background dominance, and off-white paper peak detection.
 */
export function resolveMode(
  mode: TraceMode,
  gray: Uint8Array,
  invert: boolean,
): Exclude<TraceMode, 'auto'> {
  if (mode !== 'auto') return mode

  const effective = invert ? invertGrayscale(gray) : gray
  const stats = analyzeImage(effective)

  // Clear near-white canvas (drawings, sketches, logos, icons).
  if (stats.nearWhiteFrac >= 0.55) return 'lineart'

  // Strongly bimodal dark/light histogram (silhouettes, high-contrast graphics).
  if (stats.extremeFrac >= 0.72 && stats.midtoneFrac <= 0.25) return 'lineart'
  if (
    stats.otsuSeparability >= 0.75 &&
    stats.midtoneFrac <= 0.35 &&
    stats.dynamicRange >= 60
  ) {
    return 'lineart'
  }

  // Off-white / cream paper sketch: dominant light histogram peak.
  const n = effective.length
  if (n > 0) {
    let modeBin = 0
    let modeCount = 0
    for (let i = 180; i < 256; i++) {
      if (stats.histogram[i] > modeCount) {
        modeCount = stats.histogram[i]
        modeBin = i
      }
    }
    if (modeBin >= 185) {
      let aroundPeak = 0
      const lo = Math.max(0, modeBin - 25)
      const hi = Math.min(255, modeBin + 25)
      for (let i = lo; i <= hi; i++) aroundPeak += stats.histogram[i]
      if (aroundPeak / n >= 0.55) return 'lineart'
    }
  }

  return 'photo'
}

/**
 * Detect light-lines-on-dark-background images (e.g. gold/white line art on black)
 * so auto mode can invert them without inverting large dark silhouettes on white.
 */
export function shouldAutoInvert(
  gray: Uint8Array,
  width: number,
  height: number,
  stats?: ImageStats,
): boolean {
  const n = width * height
  if (n === 0 || gray.length !== n) return false

  const st = stats ?? analyzeImage(gray)
  if (st.dynamicRange < 40) return false
  if (st.nearWhiteFrac >= 0.25) return false

  // Majority of image must be dark background (<= 55)
  let darkPixels = 0
  for (let i = 0; i <= 55; i++) darkPixels += st.histogram[i]
  const darkFrac = darkPixels / n
  if (darkFrac < 0.55) return false

  // Sample outer border band (4% inset) to distinguish dark-background line art
  // from a large dark solid silhouette on a light canvas.
  const minDim = Math.min(width, height)
  const band = Math.max(2, Math.min(24, Math.round(minDim * 0.04)))
  let borderTotal = 0
  let borderDark = 0
  const stride = Math.max(1, Math.floor(minDim / 256))

  for (let y = 0; y < height; y += stride) {
    const row = y * width
    const inYBand = y < band || y >= height - band
    if (inYBand) {
      for (let x = 0; x < width; x += stride) {
        borderTotal++
        if (gray[row + x] <= 60) borderDark++
      }
    } else {
      for (let x = 0; x < band && x < width; x += stride) {
        borderTotal++
        if (gray[row + x] <= 60) borderDark++
      }
      for (let x = Math.max(band, width - band); x < width; x += stride) {
        borderTotal++
        if (gray[row + x] <= 60) borderDark++
      }
    }
  }
  if (borderTotal === 0 || borderDark / borderTotal < 0.65) return false

  // Verify the brighter minority forms clean foreground above Otsu threshold
  const t = st.otsuThreshold
  let bgSum = 0
  let bgCnt = 0
  let fgSum = 0
  let fgCnt = 0
  for (let i = 0; i < 256; i++) {
    const c = st.histogram[i]
    if (c === 0) continue
    if (i <= t) {
      bgSum += i * c
      bgCnt += c
    } else {
      fgSum += i * c
      fgCnt += c
    }
  }
  if (bgCnt === 0 || fgCnt === 0) return false
  const fgFrac = fgCnt / n
  if (fgFrac < 0.0005 || fgFrac > 0.45) return false
  const meanBg = bgSum / bgCnt
  const meanFg = fgSum / fgCnt
  if (meanFg - meanBg < 55) return false

  // Only auto-invert when the inverted image actually classifies as lineart
  return resolveMode('auto', gray, true) === 'lineart'
}
