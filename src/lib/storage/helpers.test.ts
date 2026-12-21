import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildExportFilename,
  computeExportDimensions,
  DEFAULT_APP_SETTINGS,
  formatTime,
  getScheduleLabel,
  kToLogSlider,
  LOG_SLIDER_MAX,
  logSliderToK,
  MAX_UPLOAD_BYTES,
  parseCustomSchedule,
  sanitizeSettings,
  slugifyFilenamePart,
  validateUploadFile,
} from './helpers'
import {
  _resetMemoryStorageForTests,
  clearImages,
  deleteImage,
  listImages,
  loadSettings,
  saveImage,
  saveSettings,
} from './index'

describe('parseCustomSchedule', () => {
  it('parses, deduplicates, and sorts valid harmonic counts', () => {
    expect(parseCustomSchedule('50, 1, 10, 50, 65536')).toEqual({
      ks: [1, 10, 50, 65536],
      error: null,
    })
  })

  it('rejects empty input', () => {
    expect(parseCustomSchedule('   ')).toMatchObject({ ks: [] })
    expect(parseCustomSchedule('   ').error).toBeTruthy()
  })

  it('rejects non-integers and out-of-range values', () => {
    expect(parseCustomSchedule('1, 0, 5').error).toContain('out of range')
    expect(parseCustomSchedule('1, 70000').error).toContain('out of range')
    expect(parseCustomSchedule('1, abc, 5').error).toContain('valid whole number')
    expect(parseCustomSchedule('1.5, 4').error).toContain('valid whole number')
  })
})

describe('logarithmic fixed-k slider mapping', () => {
  it('maps exact endpoints 1 and 65536', () => {
    expect(kToLogSlider(1)).toBe(0)
    expect(logSliderToK(0)).toBe(1)
    expect(kToLogSlider(65536)).toBe(LOG_SLIDER_MAX)
    expect(logSliderToK(LOG_SLIDER_MAX)).toBe(65536)
  })

  it('is monotonic and approximates geometric midpoint (256) at 500', () => {
    expect(logSliderToK(500)).toBe(256)
    expect(kToLogSlider(256)).toBe(500)
    expect(logSliderToK(250)).toBeLessThan(logSliderToK(500))
    expect(logSliderToK(500)).toBeLessThan(logSliderToK(750))
  })
})

describe('validateUploadFile', () => {
  it('accepts valid image types within 20 MB', () => {
    expect(validateUploadFile({ name: 'sketch.png', type: 'image/png', size: 1024 })).toEqual({
      ok: true,
      error: null,
    })
    expect(validateUploadFile({ name: 'vector.svg', type: '', size: 2048 })).toEqual({
      ok: true,
      error: null,
    })
    expect(validateUploadFile({ name: 'photo.webp', type: 'image/webp', size: MAX_UPLOAD_BYTES })).toEqual({
      ok: true,
      error: null,
    })
  })

  it('rejects empty, oversized, or unsupported files', () => {
    expect(validateUploadFile({ name: 'empty.png', type: 'image/png', size: 0 }).ok).toBe(false)
    expect(validateUploadFile({ name: 'huge.jpg', type: 'image/jpeg', size: MAX_UPLOAD_BYTES + 1 }).ok).toBe(false)
    expect(validateUploadFile({ name: 'doc.pdf', type: 'application/pdf', size: 500 }).ok).toBe(false)
  })
})

describe('export helpers', () => {
  it('computes even pixel dimensions for aspect presets', () => {
    expect(computeExportDimensions('9:16', '1080p')).toEqual({ width: 1080, height: 1920, bitrate: 8_000_000 })
    expect(computeExportDimensions('9:16', '720p')).toEqual({ width: 720, height: 1280, bitrate: 4_000_000 })
    expect(computeExportDimensions('1:1', '1080p')).toEqual({ width: 1080, height: 1080, bitrate: 8_000_000 })
    expect(computeExportDimensions('16:9', '720p')).toEqual({ width: 1280, height: 720, bitrate: 4_000_000 })
  })

  it('builds sanitized export filenames', () => {
    expect(slugifyFilenamePart('My Sketch (Final).png')).toBe('my-sketch-final')
    expect(buildExportFilename('Lotus Flower.svg', [1, 3, 65536], 'mp4')).toBe('circlewave-lotus-flower-65536.mp4')
    expect(buildExportFilename('bird.png', [128], 'webm')).toBe('circlewave-bird-128.webm')
  })

  it('formats durations cleanly', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(7.9)).toBe('0:07')
    expect(formatTime(60)).toBe('1:00')
    expect(formatTime(125)).toBe('2:05')
  })
})

describe('sanitizeSettings', () => {
  it('fills defaults for missing or malformed fields', () => {
    expect(DEFAULT_APP_SETTINGS.schedule).toEqual({ kind: 'auto' })
    expect(sanitizeSettings(null)).toEqual(DEFAULT_APP_SETTINGS)
    const sanitized = sanitizeSettings({
      schedule: { kind: 'fixed', k: 999999 },
      trace: { mode: 'invalid', threshold: 2.5, invert: true },
      aspect: '4:3',
      roundSeconds: 0.2,
      showGhost: false,
      sound: false,
    })
    expect(sanitized.schedule).toEqual({ kind: 'fixed', k: 65536 })
    expect(sanitized.trace).toEqual({ mode: 'auto', threshold: 0.95, invert: true })
    expect(sanitized.aspect).toBe('9:16')
    expect(sanitized.roundSeconds).toBe(1)
    expect(sanitized.showGhost).toBe(false)
    expect(sanitized.sound).toBe(false)
  })

  it('loads legacy schedule kinds and safely migrates unknown kinds to auto', () => {
    expect(sanitizeSettings({ schedule: { kind: 'preset' } }).schedule).toEqual({ kind: 'preset' })
    expect(sanitizeSettings({ schedule: { kind: 'auto' } }).schedule).toEqual({ kind: 'auto' })
    expect(sanitizeSettings({ schedule: { kind: 'custom', ks: [10, 2, 10] } }).schedule).toEqual({
      kind: 'custom',
      ks: [2, 10],
    })
    expect(sanitizeSettings({ schedule: { kind: 'unknown-legacy' } }).schedule).toEqual({
      kind: 'auto',
    })
    expect(sanitizeSettings({ schedule: { kind: 'custom', ks: [] } }).schedule).toEqual({
      kind: 'auto',
    })
  })
})

describe('getScheduleLabel', () => {
  it('formats auto, reference, custom, and fixed labels', () => {
    expect(getScheduleLabel({ kind: 'auto' })).toBe('Auto · adapts to image')
    expect(getScheduleLabel({ kind: 'auto' }, [1, 2, 5, 8, 15, 30, 80, 128, 320, 1024])).toBe(
      'Auto · 1 → 1,024 (10 rounds)',
    )
    expect(getScheduleLabel({ kind: 'preset' })).toBe('Reference 1 → 65,536 (11 rounds)')
    expect(getScheduleLabel({ kind: 'fixed', k: 256 })).toBe('Fixed K = 256')
  })
})

describe('storage memory fallback (node env without IndexedDB)', () => {
  beforeEach(() => {
    _resetMemoryStorageForTests()
  })

  it('saves, lists, deletes, and clears images without IndexedDB', async () => {
    const file = new File(['<svg></svg>'], 'test.svg', { type: 'image/svg+xml' })
    const saved = await saveImage(file)
    expect(saved.name).toBe('test.svg')
    expect(saved.blob).toBe(file)

    const listed = await listImages()
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(saved.id)

    await deleteImage(saved.id)
    expect(await listImages()).toHaveLength(0)

    await saveImage(file)
    await clearImages()
    expect(await listImages()).toHaveLength(0)
  })

  it('persists and loads settings in fallback memory', async () => {
    expect(await loadSettings()).toBeNull()
    const custom = { ...DEFAULT_APP_SETTINGS, aspect: '1:1' as const, showGhost: false }
    await saveSettings(custom)
    expect(await loadSettings()).toEqual(custom)
  })
})
