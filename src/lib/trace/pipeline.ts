import type { PointPath, TraceMode, TraceOptions, TraceWarning } from '../types'
import { cannyEdges } from './canny'
import { buildGraphTour, buildSkeletonGraph } from './graph'
import { analyzeImage, resolveMode, shouldAutoInvert } from './preprocess'
import {
  computeContentBox,
  normalizePath,
  resampleClosedTour,
  type ContentBox,
} from './resample'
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

export class TraceError extends Error {
  readonly warnings: TraceWarning[]

  constructor(message: string, warnings: TraceWarning[] = []) {
    super(message)
    this.name = 'TraceError'
    this.warnings = warnings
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
  const autoInverted =
    !options.invert &&
    options.mode === 'auto' &&
    shouldAutoInvert(gray, width, height, stats)
  const effectiveInvert = options.invert || autoInverted
  const resolvedMode = resolveMode(options.mode, gray, effectiveInvert)

  const warnings: TraceWarning[] = []
  if (stats.lowContrast) {
    warnings.push('low-contrast')
  }

  report(0.3, 'edges')
  const minSpeckArea = Math.max(3, Math.floor(minLength * 0.5))
  let removedSpecks = 0
  let skeleton: Uint8Array
  let ink: InkMap | undefined

  if (resolvedMode === 'lineart') {
    const { mask, cutoff, normalized } = thresholdLineArt(
      gray,
      width,
      height,
      threshold,
      effectiveInvert,
    )
    ink = buildInkCoverage(normalized, width, height, cutoff)
    const speckStats = removeSpecks(mask, width, height, minSpeckArea)
    removedSpecks = speckStats.removedCount
    // Pinholes where neighbouring strokes merge would thin into ladders and
    // micro-loops; fill them before skeletonizing.
    fillSmallHoles(mask, width, height, PINHOLE_MAX_AREA)

    report(0.5, 'skeleton')
    const hollowed = hollowSolidInteriors(mask, width, height)
    skeleton = zhangSuenThin(hollowed, width, height)
  } else {
    const edges = cannyEdges(gray, width, height, threshold)
    report(0.5, 'skeleton')
    skeleton = zhangSuenThin(edges, width, height)
    const speckStats = removeSpecks(skeleton, width, height, minSpeckArea)
    removedSpecks = speckStats.removedCount
  }

  // Compute skeleton density for noise diagnostics
  let skelPixels = 0
  for (let i = 0; i < skeleton.length; i++) {
    if (skeleton[i] !== 0) skelPixels++
  }

  report(0.65, 'polylines')
  const graph = buildSkeletonGraph(skeleton, width, height, { minLength, ink })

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
    tour.connectorLengthRatio > 0.35 ||
    (graph.componentCount > 40 && tour.connectorLengthRatio > 0.22)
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
    connectorLengthRatio: tour.connectorLengthRatio,
    warnings,
  }
}
