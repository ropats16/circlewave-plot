/**
 * Shared contracts (owned by integrator, see epic issue). Every module codes
 * against these. Change only via a PR referencing the epic.
 *
 * COORDINATES: paths are normalized, aspect-preserving, centered at (0,0),
 * x right, y DOWN (canvas convention), max(|x|,|y|) <= 0.5.
 * Interleaved Float32Array [x0,y0,x1,y1,...]. Closed implicitly: the last
 * point connects back to the first; the first point is NOT duplicated.
 *
 * WORKERS: ImageBitmaps / ArrayBuffers sent to a worker are transferred
 * (caller must not reuse them). Cancellation is via AbortSignal; aborted
 * promises reject with DOMException('AbortError'). Progress is 0..1.
 */
import type { PreparedScene } from './render/prepare'

// ---------- path ----------

export interface PointPath {
  /** Interleaved x,y; length = 2 * n. */
  xy: Float32Array
  n: number
}

// ---------- trace (image -> closed path) ----------

/** 'lineart': threshold + skeletonize (best for drawings/logos).
 *  'photo': blur + Canny + contour pruning. 'auto' picks via histogram. */
export type TraceMode = 'auto' | 'lineart' | 'photo'

export interface TraceOptions {
  mode: TraceMode
  /** 0..1; higher keeps fewer edges / darker-only pixels. Default 0.5. */
  threshold: number
  /** Light lines on dark background. Default false. */
  invert: boolean
  /** Drop contours shorter than this many source px (after downscale). Default 12. */
  minLength: number
  /** Longest side the image is downscaled to. Default 1600 on desktop;
   *  callers should pass a lower value (recommended 1024) for touch/mobile devices. */
  maxSize: number
  /** Output samples, power of 2, must be > 2 * max K. Default 262144. */
  sampleCount: number
}

export const DEFAULT_TRACE_OPTIONS: TraceOptions = {
  mode: 'auto',
  threshold: 0.5,
  invert: false,
  minLength: 12,
  maxSize: 1600,
  sampleCount: 262144,
}

export type TraceWarning = 'empty' | 'very-noisy' | 'many-jumps' | 'low-contrast'

export interface TraceResult {
  path: PointPath
  /** Grayscale ghost, already cropped to the path's content box and scaled so
   *  that the ghost's full rect maps exactly to the path's normalized bounds. */
  ghost: ImageBitmap
  /** width / height of the content box (== ghost.width / ghost.height). */
  aspect: number
  /** Mode actually used (resolves 'auto'). */
  mode: Exclude<TraceMode, 'auto'>
  /** True when the tracer automatically inverted a dark-background line-art image. */
  autoInverted?: boolean
  contourCount: number
  /** Fraction of tour length that is connector jumps between contours. */
  connectorLengthRatio: number
  warnings: TraceWarning[]
}

/** Implemented in src/lib/trace (runs in a Web Worker). */
export type TraceFn = (
  image: Blob,
  options: TraceOptions,
  signal?: AbortSignal,
  onProgress?: (p: number, stage: string) => void,
) => Promise<TraceResult>

// ---------- fourier ----------

/**
 * Real Fourier series, t in [0,1):
 *   x(t) = ax[0] + Σ_{k=1..maxK} ax[k] cos(2πkt) + bx[k] sin(2πkt)
 *   y(t) = ay[0] + Σ_{k=1..maxK} ay[k] cos(2πkt) + by[k] sin(2πkt)
 * With DFT X_k = Σ_n x_n e^{-2πikn/N}:
 *   ax[0] = X_0/N, ax[k] = 2 Re(X_k)/N, bx[k] = -2 Im(X_k)/N.
 * bx[0] = by[0] = 0. Arrays have length maxK + 1. maxK = n/2 - 1.
 */
export interface Spectrum {
  n: number
  maxK: number
  ax: Float64Array
  bx: Float64Array
  ay: Float64Array
  by: Float64Array
}

/** One arm: a cos θ + b sin θ = r cos(θ + phase), θ = 2πkt,
 *  r = hypot(a,b), phase = -atan2(b, a). */
export interface Epicycle {
  k: number
  r: number
  phase: number
}

// analyze(path: PointPath): Spectrum
// reconstruct(spectrum, k, outSamples): PointPath   (truncated to harmonics 0..k, outSamples power of 2)
// epicycles(spectrum, axis: 'x'|'y', k, maxArms): Epicycle[]  (k ascending, k=1..min(k,maxArms))
// errorCurve(spectrum): Float64Array                 (RMS error of the truncation to K harmonics, per K)
// harmonicsNeeded(spectrum, tolerance?): number     (smallest K with RMS error <= tolerance, clamped to [8, MAX_K])

// ---------- timeline ----------

export interface Timeline {
  /** Harmonic count per round, e.g. DEFAULT_KS or [fixedK]. */
  harmonics: number[]
  roundSeconds: number
  endCardSeconds: number
}

export interface FrameInfo {
  phase: 'round' | 'endcard'
  roundIndex: number // clamped to last round during endcard
  k: number
  /** 0..1 within current round (1 during endcard). */
  progress: number
  /** Seconds since start. */
  time: number
}

// ---------- render ----------

export type AspectPreset = '9:16' | '1:1' | '16:9'

export interface Theme {
  background: string
  ghost: string
  ghostOpacity: number
  xChain: string // teal
  yChain: string // gold
  trace: string // gold
  pen: string // white
  text: string
  textMuted: string
}

export const DEFAULT_THEME: Theme = {
  background: '#000000',
  ghost: '#9a9a9a',
  ghostOpacity: 0.35,
  xChain: '#3fd0c4',
  yChain: '#e0b34a',
  trace: '#e8b84a',
  pen: '#ffffff',
  text: '#ffffff',
  textMuted: '#8a8a8a',
}

export interface Scene {
  spectrum: Spectrum
  ghost: ImageBitmap | null
  /** True when `ghost` is already line-on-transparent in the theme's ghost color. */
  ghostTinted?: boolean
  aspect: number
  timeline: Timeline
  theme: Theme
  showGhost: boolean
  showEquations: boolean
  /** Max epicycles drawn per chain; remainder drawn as one faint residual arm
   *  so chain tips always project exactly onto the pen. Default 64. */
  maxArms: number
  /** Every round and the chain placement, built off the main thread (see
   *  `prepareScene`). Shared by preview and export. Without it the renderer
   *  builds it on creation. */
  prepared?: PreparedScene
}

export interface RenderOptions {
  /** Backing-store pixels. */
  width: number
  height: number
  purpose: 'preview' | 'export'
  /** Burned in for every export frame incl. end card. */
  watermarkText: string | null
}

/** Stateful renderer: keeps an offscreen accumulated-trace canvas. Call draw()
 *  for any time; it redraws the trace on seek/backwards jumps. */
export interface Renderer {
  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, time: number, opts: RenderOptions): FrameInfo
  /** Release caches. */
  dispose(): void
}

// createRenderer(scene: Scene): Renderer

// ---------- export ----------

export interface ExportSettings {
  width: number
  height: number
  fps: 30 | 60
  /** bits/s; default ~8e6 for 1080p, 4e6 for 720p. */
  bitrate: number
  audio: boolean
  watermarkText: string
}

export interface ExportResult {
  blob: Blob
  mimeType: string
  extension: 'mp4' | 'webm'
  /** 'webcodecs' = deterministic offline; 'mediarecorder' = real-time fallback. */
  method: 'webcodecs' | 'mediarecorder'
  /** False when audio was requested but the browser couldn't encode it. */
  hasAudio: boolean
}

// exportVideo(scene, settings, signal?, onProgress?): Promise<ExportResult>

// ---------- storage ----------

export interface StoredImage {
  id: string
  name: string
  createdAt: number
  blob: Blob
  thumbnail: Blob
}

export type HarmonicSchedule =
  | { kind: 'auto' } // adaptive to spectrum (default)
  | { kind: 'preset' } // DEFAULT_KS
  | { kind: 'custom'; ks: number[] }
  | { kind: 'fixed'; k: number }

export interface AppSettings {
  schedule: HarmonicSchedule
  trace: Pick<TraceOptions, 'mode' | 'threshold' | 'invert'>
  aspect: AspectPreset
  roundSeconds: number
  showGhost: boolean
  sound: boolean
}

// ---------- constants ----------

export const DEFAULT_KS = [1, 3, 8, 20, 50, 128, 320, 1024, 4096, 16384, 65536]
export const MAX_K = 65536
export const WATERMARK_TEXT = 'aibuildspace.com'
export const CREATOR_HANDLE = '@leonardodavinci.si'
export const CREATOR_URL = 'https://www.instagram.com/leonardodavinci.si/'
export const ASPECTS: Record<AspectPreset, number> = { '9:16': 9 / 16, '1:1': 1, '16:9': 16 / 9 }
