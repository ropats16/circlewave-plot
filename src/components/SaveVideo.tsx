import { useEffect, useRef, useState } from 'react'
import { exportVideo } from '../lib/export'
import { buildExportFilename, chooseResolution, computeExportDimensions, type ExportResolution } from '../lib/storage/helpers'
import type { AspectPreset, ExportResult, Scene } from '../lib/types'
import { WATERMARK_TEXT } from '../lib/types'
import { canSaveVideo } from './messages'

interface SaveVideoProps {
  name: string
  /** Null until the drawing is ready. */
  scene: Scene | null
  aspect: AspectPreset
  sound: boolean
}

interface Saved {
  scene: Scene
  aspect: AspectPreset
  sound: boolean
  url: string
  filename: string
  /** Sound was wanted but this browser cannot encode it. */
  silent: boolean
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

export function SaveVideo({ name, scene, aspect, sound }: SaveVideoProps) {
  /** 0..1 while saving. */
  const [progress, setProgress] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState<Saved | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const urlRef = useRef<string | null>(null)
  const supported = canSaveVideo()

  useEffect(
    () => () => {
      abortRef.current?.abort()
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    },
    [],
  )

  const save = async () => {
    if (!scene || abortRef.current) return
    const controller = new AbortController()
    abortRef.current = controller
    setProgress(0)
    setFailed(false)
    const run = (resolution: ExportResolution): Promise<ExportResult> => {
      const size = computeExportDimensions(aspect, resolution)
      return exportVideo(scene, { ...size, fps: 30, audio: sound, watermarkText: WATERMARK_TEXT }, controller.signal, setProgress)
    }
    try {
      const resolution = chooseResolution({
        memoryGB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
        hasVideoEncoder: typeof VideoEncoder !== 'undefined',
      })
      const result = await run(resolution).catch((err: unknown) => {
        if (isAbort(err) || resolution === '720p') throw err
        console.error(err)
        return run('720p') // The device could not manage full HD.
      })
      if (controller.signal.aborted) return
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
      const url = URL.createObjectURL(result.blob)
      urlRef.current = url
      const filename = buildExportFilename(name, result.extension)
      setSaved({ scene, aspect, sound, url, filename, silent: sound && !result.hasAudio })
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
    } catch (err) {
      if (!isAbort(err)) {
        console.error(err)
        setFailed(true)
      }
    } finally {
      abortRef.current = null
      setProgress(null)
    }
  }

  // Any change makes the finished file out of date.
  const current = saved && saved.scene === scene && saved.aspect === aspect && saved.sound === sound ? saved : null

  if (progress !== null) {
    const percent = Math.round(progress * 100)
    return (
      <div className="save">
        <div role="progressbar" aria-label="Saving video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="saving">
          <i style={{ transform: `scaleX(${progress})` }} />
          <span>Saving {percent}%</span>
        </div>
        <button type="button" className="link" onClick={() => abortRef.current?.abort()}>
          Cancel
        </button>
      </div>
    )
  }
  return (
    <div className="save">
      {current ? (
        <a className="primary" href={current.url} download={current.filename}>
          Save again
        </a>
      ) : (
        <button type="button" className="primary" disabled={!scene || !supported} onClick={() => void save()}>
          Save video
        </button>
      )}
      <p role="status" className="note empty:hidden">
        {!supported
          ? 'This browser cannot save videos. Try the latest Chrome, Edge or Safari.'
          : failed
            ? 'The video could not be saved. Close other tabs and try again.'
            : current
              ? `Your video is in your downloads.${current.silent ? ' It has no sound: this browser cannot add it.' : ''}`
              : ''}
      </p>
    </div>
  )
}
