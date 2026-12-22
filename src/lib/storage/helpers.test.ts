import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildExportFilename,
  chooseResolution,
  computeExportDimensions,
  DEFAULT_APP_SETTINGS,
  formatTime,
  MAX_UPLOAD_BYTES,
  sanitizeSettings,
  slugifyFilenamePart,
  stepDetail,
  validateUploadFile,
} from './helpers'
import {
  _resetMemoryStorageForTests,
  deleteImage,
  listImages,
  loadSettings,
  saveImage,
  saveSettings,
} from './index'

describe('validateUploadFile', () => {
  it('accepts valid image types within the size limit', () => {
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

  it('leaves other picture formats to the content check', () => {
    expect(validateUploadFile({ name: 'IMG_0001.HEIC', type: '', size: 9 }).ok).toBe(true)
    expect(validateUploadFile({ name: 'funny.gif', type: 'image/gif', size: 9 }).ok).toBe(true)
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
    expect(buildExportFilename('Lotus Flower.svg', 'mp4')).toBe('circlewave-lotus-flower.mp4')
    expect(buildExportFilename('bird.png', 'webm')).toBe('circlewave-bird.webm')
  })

  it('saves in full HD unless the device would struggle', () => {
    expect(chooseResolution({ hasVideoEncoder: true })).toBe('1080p')
    expect(chooseResolution({ hasVideoEncoder: true, memoryGB: 8 })).toBe('1080p')
    expect(chooseResolution({ hasVideoEncoder: true, memoryGB: 2 })).toBe('720p')
    expect(chooseResolution({ hasVideoEncoder: false, memoryGB: 8 })).toBe('720p')
  })

  it('formats durations cleanly', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(7.9)).toBe('0:07')
    expect(formatTime(60)).toBe('1:00')
    expect(formatTime(125)).toBe('2:05')
  })
})

describe('sanitizeSettings', () => {
  it('fills defaults for missing or malformed records', () => {
    for (const bad of [null, undefined, 'x', 5, [], {}, { trace: null, look: 'neon', aspect: '4:3', sound: 1, pictureId: 7 }]) {
      expect(sanitizeSettings(bad)).toEqual(DEFAULT_APP_SETTINGS)
    }
  })

  it('loads settings saved before looks existed', () => {
    const old = {
      schedule: { kind: 'fixed', k: 256 },
      trace: { mode: 'photo', threshold: 2.5, invert: true },
      aspect: '1:1',
      roundSeconds: 9,
      showGhost: true,
      sound: false,
    }
    expect(sanitizeSettings(old)).toEqual({
      look: 'glow',
      aspect: '1:1',
      showGhost: false,
      showEquation: true,
      sound: false,
      pictureId: null,
      trace: { mode: 'photo', threshold: 0.95, invert: true },
    })
  })

  it('maps the old Floral look to Sakura, keeping the rest', () => {
    const old = { ...DEFAULT_APP_SETTINGS, look: 'floral', aspect: '16:9', showGhost: true, showEquation: undefined }
    expect(sanitizeSettings(old)).toEqual({ ...old, look: 'sakura', showEquation: true })
  })

  it('keeps current settings as they are', () => {
    const now = { ...DEFAULT_APP_SETTINGS, look: 'graph' as const, showGhost: true, showEquation: false, pictureId: 'sample:lotus' }
    expect(sanitizeSettings(now)).toEqual(now)
  })
})

describe('stepDetail', () => {
  it('steps the threshold and stops at both ends', () => {
    expect(stepDetail(0.5, 1)).toBeCloseTo(0.35)
    expect(stepDetail(0.5, -1)).toBeCloseTo(0.65)
    for (const step of [1, -1] as const) {
      let t: number | null = 0.5
      const seen = [t]
      while ((t = stepDetail(t, step)) !== null) seen.push(t)
      expect(seen.length).toBeGreaterThan(3)
      expect(seen.at(-1)).toBeCloseTo(step === 1 ? 0.05 : 0.95)
    }
  })
})

describe('storage memory fallback (node env without IndexedDB)', () => {
  beforeEach(() => {
    _resetMemoryStorageForTests()
  })

  it('saves, lists and deletes images without IndexedDB', async () => {
    const file = new File(['<svg></svg>'], 'test.svg', { type: 'image/svg+xml' })
    const saved = await saveImage(file)
    expect(saved.name).toBe('test.svg')
    expect(saved.blob).toBe(file)

    const listed = await listImages()
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(saved.id)

    await deleteImage(saved.id)
    expect(await listImages()).toHaveLength(0)
  })

  it('persists and loads settings in fallback memory', async () => {
    expect(await loadSettings()).toBeNull()
    const custom = { ...DEFAULT_APP_SETTINGS, aspect: '1:1' as const, showGhost: true }
    await saveSettings(custom)
    expect(await loadSettings()).toEqual(custom)
  })
})
