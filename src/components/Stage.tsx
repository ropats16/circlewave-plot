import { useEffect, useRef, type CSSProperties } from 'react'
import type { AspectPreset } from '../lib/types'
import { ASPECTS } from '../lib/types'

interface StageProps {
  aspect: AspectPreset
  /** Name of the picture being drawn; null when there is none. */
  name: string | null
  /** 0..1 while preparing, null once ready. */
  progress: number | null
  error: string | null
  onRetry: (() => void) | null
  onAdd: () => void
  registerCanvas: (canvas: HTMLCanvasElement | null) => void
  onCanvasResized: () => void
}

/** Shortest side of the preview, px: as sharp as the saved video, never sharper. */
const MAX_SHORT_SIDE = 1080

/** The video. */
export function Stage({ aspect, name, progress, error, onRetry, onAdd, registerCanvas, onCanvasResized }: StageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    registerCanvas(canvasRef.current)
    return () => registerCanvas(null)
  }, [registerCanvas])

  // Keep the backing store in step with the size CSS gives the canvas.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const fit = () => {
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (!w || !h) return
      const k = Math.min(window.devicePixelRatio || 1, 3, MAX_SHORT_SIDE / Math.min(w, h))
      const [width, height] = [Math.round(w * k), Math.round(h * k)]
      if (canvas.width === width && canvas.height === height) return
      canvas.width = width
      canvas.height = height
      onCanvasResized()
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [onCanvasResized])

  return (
    <div className="stage" data-stage style={{ '--ratio': ASPECTS[aspect] } as CSSProperties}>
      <canvas ref={canvasRef} role="img" aria-label={name ? `${name}, drawn by turning circles` : 'No picture yet'} />
      {error ? (
        <div role="alert" className="cover">
          <p>{error}</p>
          {onRetry && (
            <button type="button" className="link" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      ) : !name ? (
        <div className="cover">
          <p>Add a picture to start.</p>
          <button type="button" className="link" onClick={onAdd}>
            Choose a picture
          </button>
        </div>
      ) : (
        progress !== null && (
          <div className="cover">
            <p role="status">Getting your drawing ready</p>
            <div role="progressbar" aria-label="Getting your drawing ready" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="bar">
              <i style={{ transform: `scaleX(${progress})` }} />
            </div>
          </div>
        )
      )}
    </div>
  )
}
