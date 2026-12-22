import type { AppSettings, AspectPreset, LookId, TraceMode } from '../types'
import { ASPECTS, DEFAULT_TRACE_OPTIONS } from '../types'

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB

export const ACCEPTED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
])

export const ACCEPTED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg'])

export const ACCEPTED_INPUT_ATTR = '.png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml'

export const DEFAULT_TRACE_FIX: AppSettings['trace'] = {
  mode: DEFAULT_TRACE_OPTIONS.mode,
  threshold: DEFAULT_TRACE_OPTIONS.threshold,
  invert: DEFAULT_TRACE_OPTIONS.invert,
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  look: 'glow',
  aspect: '9:16',
  showGhost: false,
  showEquation: true,
  sound: true,
  pictureId: null,
  trace: DEFAULT_TRACE_FIX,
}

export interface FileLike {
  name: string
  type: string
  size: number
}

export interface FileValidationResult {
  ok: boolean
  error: string | null
}

/** Validate uploaded image type (PNG/JPG/WebP/SVG) and size (<= 20 MB). */
export function validateUploadFile(file: FileLike): FileValidationResult {
  if (file.size <= 0) {
    return { ok: false, error: 'The selected file is empty.' }
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1)
    return { ok: false, error: `File is ${mb} MB. Maximum allowed size is 20 MB.` }
  }

  const mime = file.type.toLowerCase().trim()
  const extMatch = file.name.toLowerCase().match(/(\.[a-z0-9]+)$/)
  const ext = extMatch ? extMatch[1] : ''

  const mimeValid = mime !== '' && ACCEPTED_MIME_TYPES.has(mime)
  const extValid = ext !== '' && ACCEPTED_EXTENSIONS.has(ext)

  if (!mimeValid && !extValid) {
    return {
      ok: false,
      error: 'Unsupported format. Please upload a PNG, JPG, WebP, or SVG image.',
    }
  }

  return { ok: true, error: null }
}

export type ExportResolution = '720p' | '1080p'

/**
 * Compute even pixel dimensions and recommended bitrate for export.
 * 720p means short edge = 720; 1080p means short edge = 1080.
 */
export function computeExportDimensions(
  aspect: AspectPreset,
  resolution: ExportResolution,
): { width: number; height: number; bitrate: number } {
  const base = resolution === '1080p' ? 1080 : 720
  const bitrate = resolution === '1080p' ? 8_000_000 : 4_000_000
  const ratio = ASPECTS[aspect]

  let width: number
  let height: number
  if (aspect === '9:16') {
    width = base
    height = Math.round(base / ratio)
  } else if (aspect === '16:9') {
    height = base
    width = Math.round(base * ratio)
  } else {
    width = base
    height = base
  }

  // Ensure even dimensions for H.264 / video encoders
  width = Math.round(width / 2) * 2
  height = Math.round(height / 2) * 2

  return { width, height, bitrate }
}

/**
 * Full HD, unless the device would struggle: little memory, or no hardware-backed
 * encoder API, where the video is recorded in real time.
 */
export function chooseResolution(device: { memoryGB?: number; hasVideoEncoder: boolean }): ExportResolution {
  return device.hasVideoEncoder && (device.memoryGB ?? 8) >= 4 ? '1080p' : '720p'
}

/** Sanitize image name into a safe filename slug. */
export function slugifyFilenamePart(name: string): string {
  const withoutExt = name.replace(/\.[a-z0-9]{1,8}$/i, '')
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  return slug || 'image'
}

/** Download name: `circlewave-<name>.mp4` (or `.webm`). */
export function buildExportFilename(imageName: string, extension: 'mp4' | 'webm'): string {
  return `circlewave-${slugifyFilenamePart(imageName)}.${extension}`
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

const VALID_ASPECTS = new Set<AspectPreset>(['9:16', '1:1', '16:9'])
const VALID_LOOKS = new Set<LookId>(['glow', 'sakura', 'graph', 'blueprint'])
const VALID_MODES = new Set<TraceMode>(['auto', 'lineart', 'photo'])

/**
 * Settings from storage, whatever wrote them: bad or missing fields fall back to
 * defaults. Records from before looks existed also drop `showGhost`, which was on
 * by default then. `floral` is what `sakura` was called before.
 */
export function sanitizeSettings(raw: unknown): AppSettings {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const trace = (obj.trace && typeof obj.trace === 'object' ? obj.trace : {}) as Record<string, unknown>
  const d = DEFAULT_APP_SETTINGS
  const oneOf = <T>(valid: Set<T>, value: unknown, fallback: T): T => (valid.has(value as T) ? (value as T) : fallback)
  const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
  const { threshold } = trace

  return {
    look: obj.look === 'floral' ? 'sakura' : oneOf(VALID_LOOKS, obj.look, d.look),
    aspect: oneOf(VALID_ASPECTS, obj.aspect, d.aspect),
    showGhost: 'look' in obj ? bool(obj.showGhost, d.showGhost) : d.showGhost,
    showEquation: bool(obj.showEquation, d.showEquation),
    sound: bool(obj.sound, d.sound),
    pictureId: typeof obj.pictureId === 'string' ? obj.pictureId : null,
    trace: {
      mode: oneOf(VALID_MODES, trace.mode, d.trace.mode),
      threshold:
        typeof threshold === 'number' && Number.isFinite(threshold)
          ? Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, threshold))
          : d.trace.threshold,
      invert: bool(trace.invert, d.trace.invert),
    },
  }
}

const MIN_THRESHOLD = 0.05
const MAX_THRESHOLD = 0.95
const DETAIL_STEP = 0.15

/** Trace threshold for one step more (+1) or less (-1) detail; null at the end. */
export function stepDetail(threshold: number, step: 1 | -1): number | null {
  const next = Math.round((threshold - step * DETAIL_STEP) * 100) / 100
  const clamped = Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, next))
  return Math.abs(clamped - threshold) < 0.02 ? null : clamped
}
