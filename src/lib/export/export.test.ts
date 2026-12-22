import { describe, expect, it } from 'vitest'
import { chimeTimes } from '../timeline'
import type { ExportSettings, Scene, Spectrum } from '../types'
import { WATERMARK_TEXT } from '../types'
import {
  CHIME_PARTIALS,
  exportVideo,
  getChimeTimesInBounds,
  normalizeExportDimensions,
  selectMediaRecorderMimeType,
  validateExportSettings,
} from './index'

const KS = [1, 3, 8, 20, 50, 128, 320, 1024, 4096, 16384, 65536]

function makeDummyScene(): Scene {
  const spectrum: Spectrum = {
    n: 1024,
    maxK: 64,
    ax: new Float64Array(65),
    bx: new Float64Array(65),
    ay: new Float64Array(65),
    by: new Float64Array(65),
  }
  return {
    spectrum,
    ghost: null,
    aspect: 1,
    timeline: { harmonics: KS, roundSeconds: KS.map(() => 5), endCardSeconds: 5 },
    look: 'glow',
    showGhost: false,
    showEquation: true,
    maxArms: 64,
  }
}

describe('exportVideo validation & abort handling', () => {
  const baseSettings: ExportSettings = {
    width: 1080,
    height: 1920,
    fps: 30,
    bitrate: 8_000_000,
    audio: true,
    watermarkText: WATERMARK_TEXT,
  }

  it('throws if watermarkText is empty or whitespace-only', async () => {
    const scene = makeDummyScene()
    await expect(exportVideo(scene, { ...baseSettings, watermarkText: '' })).rejects.toThrow(/watermark/i)
    await expect(exportVideo(scene, { ...baseSettings, watermarkText: '   \t\n ' })).rejects.toThrow(/watermark/i)
  })

  it('rejects with AbortError when signal is already aborted', async () => {
    const scene = makeDummyScene()
    const controller = new AbortController()
    controller.abort()

    await expect(exportVideo(scene, baseSettings, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('validates settings and rounds odd dimensions to positive even integers', () => {
    expect(normalizeExportDimensions(1080, 1920)).toEqual({ width: 1080, height: 1920 })
    expect(normalizeExportDimensions(721, 1281)).toEqual({ width: 722, height: 1282 })
    expect(normalizeExportDimensions(1, 1)).toEqual({ width: 2, height: 2 })

    const validated = validateExportSettings({
      ...baseSettings,
      width: 721,
      height: 1281,
      watermarkText: '  aibuildspace.com  ',
    })
    expect(validated.width).toBe(722)
    expect(validated.height).toBe(1282)
    expect(validated.watermarkText).toBe('aibuildspace.com')

    expect(() => validateExportSettings({ ...baseSettings, width: 0 })).toThrow()
    expect(() => validateExportSettings({ ...baseSettings, height: -10 })).toThrow()
  })
})

describe('selectMediaRecorderMimeType', () => {
  it('prefers MP4 when supported', () => {
    const picked = selectMediaRecorderMimeType((m) => m.startsWith('video/mp4') || m.startsWith('video/webm'))
    expect(picked.extension).toBe('mp4')
    expect(picked.mimeType).toContain('mp4')
  })

  it('falls back to WebM VP9/VP8 when MP4 is unsupported', () => {
    const picked = selectMediaRecorderMimeType((m) => m === 'video/webm;codecs=vp9,opus')
    expect(picked).toEqual({ mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' })
  })

  it('returns empty mimeType with webm default when nothing matches', () => {
    const picked = selectMediaRecorderMimeType(() => false)
    expect(picked).toEqual({ mimeType: '', extension: 'webm' })
  })
})

describe('chime synthesis schedule & headroom', () => {
  it('schedules all 11 chimes for default 60s timeline', () => {
    const tl = { harmonics: KS, roundSeconds: KS.map(() => 5), endCardSeconds: 5 }
    const times = getChimeTimesInBounds(tl)
    expect(times).toHaveLength(11)
    expect(times).toEqual(chimeTimes(tl))
  })

  it('drops chimes at or beyond totalDuration when endCardSeconds is 0', () => {
    const tl = { harmonics: [1, 3, 8], roundSeconds: [5, 5, 5], endCardSeconds: 0 }
    const times = getChimeTimesInBounds(tl)
    expect(times).toEqual([5, 10])
  })

  it('keeps total partial gain safely below 1.0 to avoid clipping', () => {
    const sumGain = CHIME_PARTIALS.reduce((acc, p) => acc + p.gain, 0)
    expect(sumGain).toBeGreaterThan(0.3)
    expect(sumGain).toBeLessThan(0.85)
  })
})

describe('watermark cannot be bypassed', () => {
  const base = { width: 1080, height: 1920, fps: 30 as const, bitrate: 8e6, audio: false }
  it('ignores caller-supplied text and burns the canonical watermark', () => {
    for (const text of ['​', 'my-brand.com', ' aibuildspace.com ', 'x']) {
      expect(validateExportSettings({ ...base, watermarkText: text }).watermarkText).toBe(WATERMARK_TEXT)
    }
  })
  it('still rejects empty text', () => {
    expect(() => validateExportSettings({ ...base, watermarkText: '   ' })).toThrow()
  })
})
