import { clampK } from '../timeline'
import type { AppSettings, AspectPreset, HarmonicSchedule, TraceMode } from '../types'
import { ASPECTS, DEFAULT_KS, DEFAULT_TRACE_OPTIONS, MAX_K } from '../types'

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB

export const ACCEPTED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
])

export const ACCEPTED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg'])

export const ACCEPTED_INPUT_ATTR = '.png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml'

export const LOG_SLIDER_MAX = 1000

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schedule: { kind: 'auto' },
  trace: {
    mode: DEFAULT_TRACE_OPTIONS.mode,
    threshold: DEFAULT_TRACE_OPTIONS.threshold,
    invert: DEFAULT_TRACE_OPTIONS.invert,
  },
  aspect: '9:16',
  roundSeconds: 5,
  showGhost: true,
  sound: true,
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

export interface CustomScheduleParseResult {
  ks: number[]
  error: string | null
}

/**
 * Parse a comma-separated (or whitespace-separated) list of harmonic counts.
 * Every entry must be an integer within 1..65,536. Deduplicates and sorts ascending.
 */
export function parseCustomSchedule(raw: string): CustomScheduleParseResult {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ks: [], error: 'Enter at least one harmonic count between 1 and 65,536.' }
  }

  const tokens = trimmed
    .split(/[,\n]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)

  if (tokens.length === 0) {
    return { ks: [], error: 'Enter at least one harmonic count between 1 and 65,536.' }
  }

  const parsed: number[] = []
  for (const token of tokens) {
    // Allow optional underscores or spaces inside digits? No, keep strict digits only
    if (!/^\d+$/.test(token)) {
      return {
        ks: [],
        error: `"${token}" is not a valid whole number (use comma-separated integers 1–65,536).`,
      }
    }
    const n = Number(token)
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_K) {
      return {
        ks: [],
        error: `${token} is out of range. Harmonics must be between 1 and ${MAX_K.toLocaleString('en-US')}.`,
      }
    }
    parsed.push(n)
  }

  const uniqueSorted = [...new Set(parsed)].sort((a, b) => a - b)
  if (uniqueSorted.length > 32) {
    return {
      ks: [],
      error: 'Please enter at most 32 harmonic steps.',
    }
  }

  return { ks: uniqueSorted, error: null }
}

export function formatCustomSchedule(ks: number[]): string {
  return ks.join(', ')
}

/** Convert harmonic count k in [1..65536] to logarithmic slider position in [0..1000]. */
export function kToLogSlider(k: number): number {
  const clamped = clampK(k)
  if (clamped <= 1) return 0
  if (clamped >= MAX_K) return LOG_SLIDER_MAX
  const ratio = Math.log(clamped) / Math.log(MAX_K)
  return Math.round(ratio * LOG_SLIDER_MAX)
}

/** Convert logarithmic slider position in [0..1000] to harmonic count k in [1..65536]. */
export function logSliderToK(position: number): number {
  if (!Number.isFinite(position) || position <= 0) return 1
  if (position >= LOG_SLIDER_MAX) return MAX_K
  const raw = Math.exp((position / LOG_SLIDER_MAX) * Math.log(MAX_K))
  return clampK(Math.round(raw))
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

/** Build export download filename: `circlewave-<name>-<k>.mp4` (or `.webm`). */
export function buildExportFilename(
  imageName: string,
  harmonics: number[],
  extension: 'mp4' | 'webm' = 'mp4',
): string {
  const slug = slugifyFilenamePart(imageName)
  const kTag = harmonics.length > 0 ? String(harmonics[harmonics.length - 1]) : String(MAX_K)
  return `circlewave-${slug}-${kTag}.${extension}`
}

export function formatK(k: number): string {
  return Math.round(k).toLocaleString('en-US')
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

const VALID_ASPECTS = new Set<AspectPreset>(['9:16', '1:1', '16:9'])
const VALID_MODES = new Set<TraceMode>(['auto', 'lineart', 'photo'])

/** Safely sanitize loaded settings from storage against corrupted or partial records. */
export function sanitizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_APP_SETTINGS,
      trace: { ...DEFAULT_APP_SETTINGS.trace },
    }
  }
  const obj = raw as Record<string, unknown>

  let schedule: HarmonicSchedule = { kind: 'auto' }
  const rawSched = obj.schedule as Record<string, unknown> | undefined
  if (rawSched && typeof rawSched === 'object') {
    if (rawSched.kind === 'auto') {
      schedule = { kind: 'auto' }
    } else if (rawSched.kind === 'fixed' && typeof rawSched.k === 'number') {
      schedule = { kind: 'fixed', k: clampK(rawSched.k) }
    } else if (rawSched.kind === 'custom' && Array.isArray(rawSched.ks)) {
      const validKs = rawSched.ks
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .map(clampK)
      const deduped = [...new Set(validKs)].sort((a, b) => a - b)
      schedule = deduped.length > 0 ? { kind: 'custom', ks: deduped } : { kind: 'auto' }
    } else if (rawSched.kind === 'preset') {
      schedule = { kind: 'preset' }
    }
  }

  const rawTrace = obj.trace as Record<string, unknown> | undefined
  const mode: TraceMode =
    rawTrace && typeof rawTrace.mode === 'string' && VALID_MODES.has(rawTrace.mode as TraceMode)
      ? (rawTrace.mode as TraceMode)
      : DEFAULT_APP_SETTINGS.trace.mode

  const thresholdRaw = rawTrace && typeof rawTrace.threshold === 'number' ? rawTrace.threshold : DEFAULT_APP_SETTINGS.trace.threshold
  const threshold = Math.min(0.95, Math.max(0.05, Number.isFinite(thresholdRaw) ? thresholdRaw : 0.5))

  const invert = rawTrace && typeof rawTrace.invert === 'boolean' ? rawTrace.invert : DEFAULT_APP_SETTINGS.trace.invert

  const aspect: AspectPreset =
    typeof obj.aspect === 'string' && VALID_ASPECTS.has(obj.aspect as AspectPreset)
      ? (obj.aspect as AspectPreset)
      : DEFAULT_APP_SETTINGS.aspect

  const roundSecRaw = typeof obj.roundSeconds === 'number' ? obj.roundSeconds : DEFAULT_APP_SETTINGS.roundSeconds
  const roundSeconds = Math.min(15, Math.max(1, Math.round((Number.isFinite(roundSecRaw) ? roundSecRaw : 5) * 2) / 2))

  const showGhost = typeof obj.showGhost === 'boolean' ? obj.showGhost : DEFAULT_APP_SETTINGS.showGhost
  const sound = typeof obj.sound === 'boolean' ? obj.sound : DEFAULT_APP_SETTINGS.sound

  return {
    schedule,
    trace: { mode, threshold, invert },
    aspect,
    roundSeconds,
    showGhost,
    sound,
  }
}

export function getScheduleLabel(schedule: HarmonicSchedule, autoKs?: number[] | null): string {
  if (schedule.kind === 'auto') {
    if (autoKs && autoKs.length > 0) {
      const first = autoKs[0]
      const last = autoKs[autoKs.length - 1]
      const n = autoKs.length
      return `Auto · ${formatK(first)} → ${formatK(last)} (${n} round${n === 1 ? '' : 's'})`
    }
    return 'Auto · adapts to image'
  }
  if (schedule.kind === 'preset') {
    return `Reference 1 → ${formatK(DEFAULT_KS[DEFAULT_KS.length - 1])} (${DEFAULT_KS.length} rounds)`
  }
  if (schedule.kind === 'fixed') {
    return `Fixed K = ${formatK(schedule.k)}`
  }
  const n = schedule.ks.length
  if (n === 0) return 'Custom'
  if (n === 1) return `Custom K = ${formatK(schedule.ks[0])}`
  return `Custom (${n} rounds: ${formatK(schedule.ks[0])} → ${formatK(schedule.ks[n - 1])})`
}
