import type { PointPath, TraceMode, TraceOptions, TraceWarning } from '../types'
import { buildGraphTour, buildSkeletonGraph } from './graph'
import { photoLines } from './photo'
import { blur } from './filters'
import { analyzeImage } from './preprocess'
import {
  computeContentBox,
  normalizePath,
  resampleClosedTour,
  type ContentBox,
} from './resample'
import { chooseRoute, lacksLines, levelGround } from './route'
import { hollowSolidInteriors, zhangSuenThin } from './skeleton'
import { buildInkCoverage, type InkMap } from './smooth'
import { fillSmallHoles, removeSpecks, thresholdLineArt } from './threshold'

/** Enclosed background holes up to this many pixels are filled as pinholes. */
const PINHOLE_MAX_AREA = 6

export interface PureTraceResult {
  path: PointPath
  box: ContentBox
  aspect: number
  mode: Exclude<TraceMode, 'auto'>
  autoInverted: boolean
  contourCount: number
  connectorLengthRatio: number
  warnings: TraceWarning[]
}

/** Why a picture cannot be drawn, for the message the user sees. */
export type TraceProblem = 'empty' | 'decode' | 'heic' | 'too-large' | 'timeout'

export class TraceError extends Error {
  readonly warnings: TraceWarning[]
  readonly problem: TraceProblem | undefined

  constructor(message: string, warnings: TraceWarning[] = [], problem?: TraceProblem) {
    super(message)
    this.name = 'TraceError'
    this.warnings = warnings
    this.problem = problem ?? (warnings.includes('empty') ? 'empty' : undefined)
  }
}

/**
 * Pure, DOM-free tracing pipeline operating on a grayscale Uint8Array bitmap.
 * Shared by the Web Worker and unit tests in Node.
 */
export function traceGrayscale(
  gray: Uint8Array,
  width: number,
  height: number,
  options: TraceOptions,
  onProgress?: (p: number, stage: string) => void,
  rgba?: Uint8ClampedArray,
): PureTraceResult {
  const report = (p: number, stage: string): void => {
    onProgress?.(p, stage)
  }

  if (width <= 0 || height <= 0 || gray.length !== width * height) {
    throw new TraceError('Invalid image dimensions for tracing', ['empty'])
  }

  const threshold = Number.isFinite(options.threshold)
    ? Math.max(0, Math.min(1, options.threshold))
    : 0.5
  const minLength = Math.max(2, Number.isFinite(options.minLength) ? options.minLength : 12)
  const sampleCount = Math.max(4, Math.round(options.sampleCount || 262144))

  report(0.15, 'preprocess')
  const stats = analyzeImage(gray)
  const route = chooseRoute(gray, width, height, options.mode, options.invert, rgba)
  const autoInverted = route.light && !options.invert
  const effectiveInvert = route.light
  const resolvedMode = route.mode

  const warnings: TraceWarning[] = []
  if (stats.lowContrast) {
    warnings.push('low-contrast')
  }

  report(0.3, 'edges')
  const minSpeckArea = Math.max(3, Math.floor(minLength * 0.5))
  let removedSpecks = 0
  let skeleton: Uint8Array
  let ink: InkMap | undefined
  let gw = width
  let gh = height
  let scale = 1
  let visibleJoins = 0

  if (resolvedMode === 'lineart') {
    const stencil = lacksLines(route.fit)
    const { mask, cutoff, normalized } = thresholdLineArt(
      stencil ? soften(gray, width, height) : levelGround(gray, width, height, route.light, route.fit),
      width,
      height,
      threshold,
      effectiveInvert,
    )
    if (!stencil) ink = buildInkCoverage(normalized, width, height, cutoff)
    const speckStats = removeSpecks(mask, width, height, stencil ? Math.max(minSpeckArea, (width * height) / 4000) : minSpeckArea)
    removedSpecks = speckStats.removedCount
    // Pinholes where neighbouring strokes merge would thin into ladders and
    // micro-loops; fill them before skeletonizing.
    fillSmallHoles(mask, width, height, stencil ? Math.round((width * height) / 8000) : PINHOLE_MAX_AREA)

    report(0.5, 'skeleton')
    const hollowed = stencil ? outline(mask, width, height) : hollowSolidInteriors(mask, width, height)
    skeleton = zhangSuenThin(hollowed, width, height)
  } else {
    const lines = photoLines({ data: rgba ?? gray, channels: rgba ? 4 : 1, width, height }, threshold, effectiveInvert, options.maxSize)
    skeleton = lines.skeleton
    gw = lines.width
    gh = lines.height
    scale = lines.scale
    visibleJoins = lines.visibleJoins
  }

  // Compute skeleton density for noise diagnostics
  let skelPixels = 0
  for (let i = 0; i < skeleton.length; i++) {
    if (skeleton[i] !== 0) skelPixels++
  }

  report(0.65, 'polylines')
  const graph = buildSkeletonGraph(skeleton, gw, gh, { minLength, ink, ...((resolvedMode === 'photo' || !ink) && { smoothSigma: 2.2 }) })

  if (graph.edges.length === 0) {
    const emptyWarnings: TraceWarning[] = ['empty', ...warnings]
    if (removedSpecks > 50 || graph.droppedComponents > 50) {
      emptyWarnings.push('very-noisy')
    }
    throw new TraceError(
      stats.dynamicRange < 12
        ? 'No contours found: image appears blank or uniform.'
        : 'No contours found: try adjusting the threshold, toggling invert, or switching trace mode.',
      emptyWarnings,
    )
  }

  report(0.8, 'tour')
  const tour = buildGraphTour(graph)
  if (scale !== 1) for (let i = 0; i < tour.points.length; i++) tour.points[i] *= scale

  // Joins drawn into the strokes are walked there and back, like the tour's own.
  const connectorLengthRatio = Math.min(
    1,
    tour.connectorLengthRatio + (2 * visibleJoins) / Math.max(1, tour.contourLength + tour.connectorLength),
  )

  report(0.92, 'resample')
  const box = computeContentBox(tour.points, width, height)
  const resampled = resampleClosedTour(tour.points, sampleCount)
  const { path, aspect } = normalizePath(resampled, box)

  // Diagnostic warnings
  const skelDensity = skelPixels / (width * height)
  const totalDropped = removedSpecks + graph.droppedComponents
  if (
    (totalDropped > 120 && totalDropped > graph.componentCount * 4) ||
    graph.componentCount > 250 ||
    skelDensity > 0.25
  ) {
    warnings.push('very-noisy')
  }
  if (
    connectorLengthRatio > 0.35 ||
    (graph.componentCount > 40 && connectorLengthRatio > 0.22)
  ) {
    warnings.push('many-jumps')
  }

  return {
    path,
    box,
    aspect,
    mode: resolvedMode,
    autoInverted,
    contourCount: graph.componentCount,
    connectorLengthRatio,
    warnings,
  }
}

/** A photo traced as line art: outline its dark masses, not its grain. */
function soften(gray: Uint8Array, width: number, height: number): Uint8Array {
  return Uint8Array.from(blur(Float32Array.from(gray), width, height, Math.max(width, height) / 300))
}

/** Edge pixels of the filled areas, leaving out where they meet the picture's rim. */
function outline(mask: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let y = 3; y < height - 3; y++) {
    for (let i = y * width + 3; i < (y + 1) * width - 3; i++) {
      if (mask[i] && !(mask[i - 1] && mask[i + 1] && mask[i - width] && mask[i + width])) out[i] = 1
    }
  }
  return out
}

