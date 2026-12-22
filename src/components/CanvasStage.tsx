import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { formatK } from '../lib/storage/helpers'
import type { AspectPreset, FrameInfo, StoredImage, TraceWarning } from '../lib/types'
import { ASPECTS } from '../lib/types'
import { BlobImage } from './BlobImage'
import { SAMPLE_ARTWORKS, type SampleArtwork } from './samples'
import type { PipelineStatus, TraceMeta } from './usePipeline'

interface CanvasStageProps {
  activeImage: StoredImage | null
  aspect: AspectPreset
  status: PipelineStatus
  progress: number
  stage: string
  error: string | null
  warnings: TraceWarning[]
  traceMeta: TraceMeta | null
  frameInfo: FrameInfo
  totalRounds: number
  showGhost: boolean
  onRegisterCanvas: (canvas: HTMLCanvasElement | null) => void
  onCanvasResized: () => void
  onPickFileClick: () => void
  onDropFile: (file: File) => void
  onSelectSample: (sample: SampleArtwork) => void
  onRetry: () => void
  /** Re-trace with a higher threshold (offered when the trace looks noisy). Null hides it. */
  onCleanup: (() => void) | null
  loadingSampleId: string | null
}

const WARNING_LABELS: Record<TraceWarning, string> = {
  empty: 'No contours detected — try adjusting threshold or invert.',
  'very-noisy': 'Image has many fine edges — raising threshold may clean the trace.',
  'many-jumps': 'Many disconnected segments — line art or higher threshold traces cleaner.',
  'low-contrast': 'Low contrast image — try adjusting threshold or trace mode.',
}

export function CanvasStage({
  activeImage,
  aspect,
  status,
  progress,
  stage,
  error,
  warnings,
  traceMeta,
  frameInfo,
  totalRounds,
  showGhost,
  onRegisterCanvas,
  onCanvasResized,
  onPickFileClick,
  onDropFile,
  onSelectSample,
  onRetry,
  onCleanup,
  loadingSampleId,
}: CanvasStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })
  const [isDragOver, setIsDragOver] = useState(false)

  // Track stage container size for strict aspect-ratio fitting
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const rect = el.getBoundingClientRect()
      setContainerSize((prev) => {
        const w = Math.floor(rect.width)
        const h = Math.floor(rect.height)
        if (prev.width === w && prev.height === h) return prev
        return { width: w, height: h }
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Compute exact fitted CSS dimensions preserving ASPECTS[aspect]
  const fittedSize = useMemo(() => {
    const ratio = ASPECTS[aspect]
    const pad = 16
    const availW = Math.max(160, containerSize.width - pad)
    const availH = Math.max(180, containerSize.height - pad)

    let w = availW
    let h = w / ratio
    if (h > availH) {
      h = availH
      w = h * ratio
    }
    return {
      width: Math.max(120, Math.floor(w)),
      height: Math.max(120, Math.floor(h)),
    }
  }, [aspect, containerSize.width, containerSize.height])

  // Sync HiDPI backing store to devicePixelRatio whenever CSS size changes
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !activeImage) return
    const dpr = Math.min(window.devicePixelRatio || 1, 3)
    const nextW = Math.max(1, Math.round(fittedSize.width * dpr))
    const nextH = Math.max(1, Math.round(fittedSize.height * dpr))
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW
      canvas.height = nextH
      onCanvasResized()
    }
  }, [activeImage, fittedSize.width, fittedSize.height, onCanvasResized])

  // Register canvas ref with pipeline hook
  useEffect(() => {
    onRegisterCanvas(activeImage ? canvasRef.current : null)
    return () => onRegisterCanvas(null)
  }, [activeImage, onRegisterCanvas])

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    if (!isDragOver) setIsDragOver(true)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false)
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) {
      onDropFile(file)
    }
  }

  return (
    <div className="flex flex-col gap-2 w-full min-w-0">
      <div
        ref={containerRef}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative w-full h-[54dvh] min-h-[340px] sm:h-[58dvh] lg:h-[calc(100dvh-16.25rem)] lg:min-h-[400px] max-h-[840px] rounded-2xl border transition-colors overflow-hidden flex items-center justify-center bg-black ${
          isDragOver
            ? 'border-[#3fd0c4] shadow-[0_0_0_1px_rgba(63,208,196,0.4),inset_0_0_40px_rgba(63,208,196,0.08)]'
            : 'border-[#1d222b]'
        }`}
      >
        {/* Subtle lab registration crosshairs in stage corners */}
        <span className="pointer-events-none absolute top-3 left-3 w-3 h-3 border-t border-l border-[#2a3240]" aria-hidden="true" />
        <span className="pointer-events-none absolute top-3 right-3 w-3 h-3 border-t border-r border-[#2a3240]" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-3 left-3 w-3 h-3 border-b border-l border-[#2a3240]" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-3 right-3 w-3 h-3 border-b border-r border-[#2a3240]" aria-hidden="true" />

        {!activeImage ? (
          /* Empty state: atmospheric dark math-lab dropzone */
          <div className="lab-grid-bg w-full h-full flex flex-col items-center justify-center p-4 sm:p-8 text-center relative overflow-y-auto">
            {/* Decorative epicycle diagram backdrop */}
            <svg
              className="pointer-events-none absolute w-[260px] h-[260px] sm:w-[380px] sm:h-[380px] opacity-[0.14]"
              viewBox="0 0 320 320"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="160" cy="160" r="118" stroke="#3fd0c4" strokeWidth="1" strokeDasharray="3 5" />
              <circle cx="160" cy="160" r="72" stroke="#3fd0c4" strokeWidth="1" />
              <circle cx="211" cy="109" r="36" stroke="#e0b34a" strokeWidth="1.2" />
              <circle cx="236" cy="134" r="14" stroke="#e0b34a" strokeWidth="1" />
              <line x1="160" y1="160" x2="211" y2="109" stroke="#3fd0c4" strokeWidth="1" />
              <line x1="211" y1="109" x2="236" y2="134" stroke="#e0b34a" strokeWidth="1" />
              <circle cx="246" cy="126" r="3" fill="#ffffff" />
            </svg>

            <div className="relative z-10 max-w-md w-full flex flex-col items-center">
              <div className="font-serif italic text-xs sm:text-sm tracking-wide flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 mb-2.5">
                <span className="text-[#3fd0c4]">x(t) = a₀ + Σ aₖ cos(2πkt) + bₖ sin(2πkt)</span>
                <span className="text-[#e0b34a]">y(t) = c₀ + Σ cₖ cos(2πkt) + dₖ sin(2πkt)</span>
              </div>

              <h1 className="font-serif text-2xl sm:text-4xl font-semibold tracking-tight text-white">
                One curve. <span className="text-[#e0b34a]">65,536 circles.</span>
              </h1>
              <p className="mt-2 text-xs sm:text-sm text-[#9aa1ad] max-w-sm leading-relaxed">
                Drop a drawing, logo, or portrait to decompose it into rotating Fourier epicycles.
                Everything stays in your browser.
              </p>

              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onPickFileClick}
                  className="min-h-[44px] px-5 rounded-lg bg-[#3fd0c4] text-[#040607] font-medium text-sm hover:bg-[#5ce0d4] active:scale-[0.98] transition inline-flex items-center gap-2 cursor-pointer"
                >
                  <svg className="w-4 h-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M10 13V4.5m0 0L6.5 8M10 4.5L13.5 8M4 13.5v1A1.5 1.5 0 0 0 5.5 16h9a1.5 1.5 0 0 0 1.5-1.5v-1"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Upload image
                </button>
                <span className="text-[11px] font-mono text-[#7c8390] px-2.5 py-2 rounded-lg border border-[#1d222b] bg-[#0b0d11]/80">
                  PNG · JPG · WebP · SVG · or Paste (⌘V)
                </span>
              </div>

              {/* Bundled sample quick-launch */}
              <div className="mt-6 w-full">
                <div className="text-[10px] uppercase tracking-[0.14em] text-[#7c8390] mb-2">
                  Or start with original line art
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {SAMPLE_ARTWORKS.map((sample) => {
                    const isLoading = loadingSampleId === sample.id
                    return (
                      <button
                        key={sample.id}
                        type="button"
                        disabled={loadingSampleId !== null}
                        onClick={() => onSelectSample(sample)}
                        className="group min-h-[44px] p-2 rounded-xl border border-[#1f2530] bg-[#0b0d11]/90 hover:border-[#3fd0c4]/60 hover:bg-[#10141c] transition flex flex-col items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-lg bg-[#f4f5f7] p-1 overflow-hidden flex items-center justify-center">
                          <img
                            src={sample.url}
                            alt=""
                            aria-hidden="true"
                            className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                          />
                        </div>
                        <span className="text-xs font-medium text-[#e4e7ee]">
                          {isLoading ? 'Loading…' : sample.name}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Active image: strict aspect-ratio HiDPI canvas box */
          <div
            style={{ width: `${fittedSize.width}px`, height: `${fittedSize.height}px` }}
            className="relative bg-black rounded-lg border border-[#232936] shadow-[0_0_60px_rgba(0,0,0,0.9)] overflow-hidden shrink-0"
          >
            <canvas
              ref={canvasRef}
              aria-label={`Fourier epicycle animation for ${activeImage.name}`}
              className="block w-full h-full"
            />

            {/* Fallback ghost preview + math-lab overlay when pipeline is loading or stubbed/errored */}
            {status !== 'ready' && (
              <div className="absolute inset-0 flex flex-col justify-between p-3 sm:p-4 bg-black/85">
                {/* Faint grayscale preview of uploaded image */}
                {showGhost && (
                  <BlobImage
                    blob={activeImage.blob}
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 w-full h-full object-contain p-8 opacity-25 grayscale contrast-125"
                  />
                )}

                {/* Top-left reference equations */}
                <div className="relative z-10 font-serif text-[11px] sm:text-xs leading-snug select-none">
                  <div className="text-[#3fd0c4]/90 truncate">
                    x(t) = a₀ + Σ aₖ cos(2πkt) + bₖ sin(2πkt)
                  </div>
                  <div className="text-[#e0b34a]/90 truncate">
                    y(t) = c₀ + Σ cₖ cos(2πkt) + dₖ sin(2πkt)
                  </div>
                  <div className="text-[#8a909b] font-mono text-[10px] mt-0.5">
                    k = 1 … {formatK(frameInfo.k)}
                  </div>
                </div>

                {/* Center status overlay: tracing progress or graceful error */}
                <div className="relative z-10 my-auto flex flex-col items-center justify-center text-center px-2">
                  {(status === 'tracing' || status === 'analyzing' || status === 'preparing') && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="w-full max-w-[260px] rounded-xl border border-[#232a36] bg-[#090b0f]/95 p-3.5 backdrop-blur-sm"
                    >
                      <div className="text-xs font-medium text-[#e6e9ef]">{stage || 'Processing…'}</div>
                      <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#1a1f29] overflow-hidden">
                        <div
                          className="h-full bg-[#3fd0c4] transition-all duration-150"
                          style={{ width: `${Math.round(progress * 100)}%` }}
                        />
                      </div>
                      <div className="mt-1.5 text-[11px] font-mono text-[#8a909b]">
                        {Math.round(progress * 100)}%
                      </div>
                    </div>
                  )}

                  {status === 'error' && (
                    <div
                      role="alert"
                      className="w-full max-w-[290px] rounded-xl border border-[#e0b34a]/35 bg-[#0b0d11]/95 p-3.5 backdrop-blur-sm shadow-lg"
                    >
                      <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-[#e0b34a]">
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                          <path
                            d="M10 6.5v4m0 3h.01M8.6 3.4 2.4 14.2A1.5 1.5 0 0 0 3.7 16.5h12.6a1.5 1.5 0 0 0 1.3-2.3L11.4 3.4a1.5 1.5 0 0 0-2.8 0Z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span>Pipeline unavailable</span>
                      </div>
                      <p className="mt-1.5 text-[11px] font-mono text-[#cfd5df] break-words">
                        {error || 'Unable to trace or render this image.'}
                      </p>
                      <p className="mt-1 text-[11px] text-[#8a909b]">
                        Image saved locally. Timeline & settings remain active.
                      </p>
                      <button
                        type="button"
                        onClick={onRetry}
                        className="mt-2.5 min-h-[44px] w-full rounded-lg border border-[#3fd0c4]/40 bg-[#3fd0c4]/10 text-[#3fd0c4] hover:bg-[#3fd0c4]/20 text-xs font-medium transition cursor-pointer"
                      >
                        Retry pipeline
                      </button>
                    </div>
                  )}
                </div>

                {/* Bottom overlay matching reel geometry */}
                <div className="relative z-10 flex items-end justify-between select-none">
                  <div>
                    <div className="text-[9px] tracking-[0.16em] uppercase text-[#8a909b]">
                      Harmonics
                    </div>
                    <div className="font-mono text-lg sm:text-xl font-semibold text-white leading-none tabular-nums">
                      {formatK(frameInfo.k)}
                    </div>
                  </div>
                  <div className="font-mono text-xs text-[#8a909b] tabular-nums">
                    {frameInfo.phase === 'endcard'
                      ? 'END'
                      : `${frameInfo.roundIndex + 1} / ${totalRounds}`}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Drag overlay indicator when dragging over an active canvas */}
        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-20 bg-[#050608]/80 backdrop-blur-[2px] flex items-center justify-center p-4">
            <div className="rounded-xl border border-[#3fd0c4] bg-[#0b0d11] px-5 py-4 text-center">
              <p className="font-serif text-lg text-white">Drop image to trace</p>
              <p className="text-xs text-[#3fd0c4] mt-0.5">Stays 100% in your browser</p>
            </div>
          </div>
        )}
      </div>

      {/* Trace metadata & warnings strip */}
      {(traceMeta || warnings.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs">
          {traceMeta && (
            <div className="font-mono text-[11px] text-[#8a909b] flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                Mode: <strong className="text-[#cfd5df] font-medium">{traceMeta.resolvedMode}</strong>
              </span>
              <span>
                Contours: <strong className="text-[#cfd5df] font-medium">{traceMeta.contourCount}</strong>
              </span>
              <span>
                Jumps:{' '}
                <strong className="text-[#cfd5df] font-medium">
                  {Math.round(traceMeta.connectorLengthRatio * 100)}%
                </strong>
              </span>
            </div>
          )}
          {warnings.length > 0 && (
            <div role="status" className="flex flex-wrap gap-1.5">
              {warnings.map((w) => (
                <span
                  key={w}
                  className="text-[11px] px-2 py-0.5 rounded-md border border-[#e0b34a]/35 bg-[#e0b34a]/10 text-[#e0b34a]"
                >
                  {WARNING_LABELS[w]}
                </span>
              ))}
              {onCleanup && (warnings.includes('many-jumps') || warnings.includes('very-noisy')) && (
                <button
                  type="button"
                  onClick={onCleanup}
                  className="min-h-[44px] text-[11px] px-3 rounded-md border border-[#3fd0c4]/45 bg-[#3fd0c4]/10 text-[#3fd0c4] hover:bg-[#3fd0c4]/20 transition cursor-pointer"
                >
                  Clean up trace (raise threshold)
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
